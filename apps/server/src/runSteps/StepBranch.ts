import { CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import {
  type RunStepBranchInput,
  type RunStepBranchResult,
  RunStepsError,
} from "@t3tools/contracts/runSteps";
import { buildTemporaryWorktreeBranchName } from "@t3tools/shared/git";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";

import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as ResultHome from "../home/ResultHome.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as Swarms from "../swarm/Swarms.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import { handoverMessage } from "./handover.ts";
import * as RunSteps from "./RunSteps.ts";
import * as RunStepStore from "./RunStepStore.ts";

const SETTLED: ReadonlySet<string> = new Set(["completed", "interrupted", "failed", "cancelled"]);

export class StepBranch extends Context.Service<
  StepBranch,
  {
    /** `scope` is the caller's, for a race. */
    readonly branch: (
      scope: McpInvocationScope,
      input: RunStepBranchInput,
    ) => Effect.Effect<RunStepBranchResult, RunStepsError>;
  }
>()("t3/runSteps/StepBranch") {}

export const make = Effect.gen(function* () {
  const runSteps = yield* RunSteps.RunSteps;
  const store = yield* RunStepStore.make;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const launches = yield* ThreadLaunchService.ThreadLaunchService;
  const projects = yield* ProjectService.ProjectService;
  const checkpointStore = yield* CheckpointStore.CheckpointStore;
  const gitWorkflow = yield* GitWorkflowService.GitWorkflowService;
  const swarms = yield* Swarms.Swarms;
  const home = yield* ResultHome.ResultHome;
  const git = yield* VcsProcess.VcsProcess;
  const random = yield* SecureRandom.SecureRandom;
  const lock = yield* Semaphore.make(1);

  const branch = Effect.fn("StepBranch.branch")(
    function* (scope: McpInvocationScope, input: RunStepBranchInput) {
      const messageId = MessageId.make(`message:step-branch:${input.newThreadId}`);
      const existing = yield* threads
        .getThreadShell(input.newThreadId)
        .pipe(Effect.orElseSucceed(() => null));
      const hasMessage = threads
        .getThreadRecords(input.newThreadId, ["messages"], { messageIds: [messageId] })
        .pipe(Effect.map(({ messages }) => messages.length > 0));
      if (existing !== null && (yield* hasMessage)) return { threadId: input.newThreadId };
      const { list, step, place } = yield* runSteps.find(input);
      const { thread, runs } = yield* threads.getThreadRecords(input.threadId, ["runs"]);
      const project = Option.getOrUndefined(yield* projects.getById(thread.projectId));
      if (project === undefined)
        return yield* RunSteps.stepsError("not_found", "This project is gone.");

      const runGit = (args: ReadonlyArray<string>, env?: Record<string, string>) =>
        git
          .run({
            operation: "StepBranch.branch",
            command: "git",
            cwd: place.cwd,
            args,
            ...(env === undefined ? {} : { env: { ...process.env, ...env } }),
          })
          .pipe(Effect.map((result) => result.stdout.trim()));
      // A snapshot's first parent is the commit the folder was on.
      const head = yield* runGit(["rev-parse", "--verify", `${place.ref}^1`]);
      const name = yield* random.randomBytes(4).pipe(Effect.map(Hex.encode));
      const newBranch = buildTemporaryWorktreeBranchName(() => name);
      // Racers start from a commit, so the step's files become one on the new branch.
      const start =
        input.race === undefined
          ? head
          : yield* runGit(
              [
                "commit-tree",
                `${place.ref}^{tree}`,
                "-p",
                head,
                "-m",
                `Files after step ${step.number}`,
              ],
              {
                GIT_AUTHOR_NAME: "Fox",
                GIT_AUTHOR_EMAIL: "fox@localhost",
                GIT_COMMITTER_NAME: "Fox",
                GIT_COMMITTER_EMAIL: "fox@localhost",
              },
            );
      // An earlier try may have left the chat with its folder, but without its work.
      const kept =
        existing !== null &&
        existing.worktreePath !== null &&
        existing.worktreePath !== thread.worktreePath
          ? { path: existing.worktreePath, refName: existing.branch }
          : null;
      const worktree =
        kept ??
        (yield* gitWorkflow.createWorktree(
          { cwd: project.workspaceRoot, refName: start, newRefName: newBranch, path: null },
          { refreshIndexBeforeReturning: true },
        )).worktree;
      const discard = gitWorkflow
        .removeWorktree({ cwd: project.workspaceRoot, path: worktree.path, force: true })
        .pipe(Effect.ignore({ log: "Warn" }));

      return yield* Effect.gen(function* () {
        if (kept === null && input.race === undefined) {
          const restored = yield* checkpointStore.restoreCheckpoint({
            cwd: worktree.path,
            checkpointRef: place.ref,
          });
          if (!restored)
            return yield* RunSteps.stepsError("no_snapshot", "The files of this step are gone.");
        }
        if (kept === null) {
          yield* home.continueFrom({
            source: input.threadId,
            threadId: input.newThreadId,
            copy: worktree.path,
            files: place.ref,
          });
        }
        const text = handoverMessage({
          instructions: input.instructions,
          step: step.number,
          steps: list.steps,
          conversation: yield* store.conversation(input.threadId, input.runId, input.itemId),
        });
        const title = `${thread.title} (from step ${step.number})`;
        const own = runs.find((run) => run.id === input.runId);
        const before = runs
          .filter(
            (run) => own !== undefined && run.ordinal < own.ordinal && SETTLED.has(run.status),
          )
          .toSorted((left, right) => right.ordinal - left.ordinal)[0];
        const launch = {
          commandId: CommandId.make(`step-branch:${input.newThreadId}:${name}`),
          threadId: input.newThreadId,
          projectId: thread.projectId,
          title,
          titleRenamed: true,
          modelSelection: input.modelSelection ?? thread.modelSelection,
          runtimeMode: thread.runtimeMode,
          interactionMode: thread.interactionMode,
          workspaceStrategy: {
            type: "existing_worktree" as const,
            worktreePath: worktree.path,
            ...(worktree.refName === null ? {} : { branch: worktree.refName }),
          },
          createdBy: "user" as const,
          creationSource: "web" as const,
        };
        if (input.race !== undefined) {
          if (existing === null) {
            yield* launches.launch(launch);
          } else if (kept === null) {
            yield* threads.dispatch({
              type: "thread.metadata.update",
              commandId: launch.commandId,
              threadId: input.newThreadId,
              branch: worktree.refName,
              worktreePath: worktree.path,
              expectedEmpty: true,
            });
          }
          yield* swarms.raceStart(scope, {
            leadThreadId: input.newThreadId,
            // With an id of its own a race that already runs is not started twice.
            messageId: MessageId.make(`message:step-race:${input.newThreadId}`),
            task: text,
            agents: input.race,
          });
          yield* store.countUse("raced");
          return { threadId: input.newThreadId };
        }
        if (existing === null && before !== undefined) {
          yield* threads.dispatch({
            type: "thread.fork",
            commandId: CommandId.make(`step-branch-fork:${input.newThreadId}:${name}`),
            sourceThreadId: input.threadId,
            targetThreadId: input.newThreadId,
            sourcePoint: { type: "run", runId: before.id },
            title,
            createdBy: "user",
            creationSource: "web",
          });
        }
        yield* launches.launch({
          ...launch,
          ...(existing === null && before === undefined ? {} : { reuseExistingThread: true }),
          initialMessage: {
            messageId,
            text,
            attachments: [],
          },
        });
        yield* store.countUse("branched");
        return { threadId: input.newThreadId };
      }).pipe(
        // Once the chat has the folder or its message, the folder is the person's.
        Effect.tapCause(() =>
          kept !== null
            ? Effect.void
            : threads.getThreadShell(input.newThreadId).pipe(
                Effect.flatMap((created) =>
                  created === null
                    ? Effect.succeed(false)
                    : created.worktreePath === worktree.path
                      ? Effect.succeed(true)
                      : hasMessage,
                ),
                Effect.flatMap((used) => (used ? Effect.void : discard)),
                Effect.ignore({ log: "Warn" }),
              ),
        ),
      );
    },
    RunSteps.orStepsError("The new chat could not be started."),
    lock.withPermits(1),
  );
  return StepBranch.of({ branch });
});

export const layer = Layer.effect(StepBranch, make);
