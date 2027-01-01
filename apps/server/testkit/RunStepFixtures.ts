// oxlint-disable effecttsgo/node-builtin-import -- a real repository is driven with plain Git, outside the code under test
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CheckpointScopeId,
  ProviderThreadId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as CheckpointStore from "../src/checkpointing/CheckpointStore.ts";
import * as ServerConfig from "../src/config.ts";
import * as CheckpointService from "../src/orchestration-v2/CheckpointService.ts";
import * as ProjectionStore from "../src/orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "../src/persistence/Sqlite.ts";
import * as ProcessRunner from "../src/processRunner.ts";
import * as RunStepRecorder from "../src/runSteps/RunStepRecorder.ts";
import * as RunSteps from "../src/runSteps/RunSteps.ts";
import * as StepSearch from "../src/runSteps/StepSearch.ts";
import * as VcsDriverRegistry from "../src/vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../src/vcs/VcsProcess.ts";
import {
  checkpointScopeCreatedEvent,
  makeCheckpointScope,
  workspaceFoldersTestLayer,
} from "./CheckpointFixtures.ts";
import {
  makeRun,
  makeThread,
  makeTurnItem,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "./PersistenceFixtures.ts";

export const gitIn = (cwd: string, ...args: ReadonlyArray<string>) =>
  NodeChildProcess.execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_OPTIONAL_LOCKS: "0",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

export function conflictingMerge(cwd: string, branch: string) {
  try {
    gitIn(cwd, "merge", branch);
  } catch {
    return;
  }
  throw new Error("The merge was meant to conflict.");
}

export const temporaryFolder = Effect.acquireRelease(
  Effect.sync(() =>
    NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "run-steps-"))),
  ),
  (folder) => Effect.sync(() => NodeFS.rmSync(folder, { recursive: true, force: true })),
);

/** All that is the person's in a repository: branch, refs, index, stash, status, worktrees. */
export const personsGitState = (cwd: string) => ({
  head: NodeFS.readFileSync(
    NodePath.join(gitIn(cwd, "rev-parse", "--absolute-git-dir").trim(), "HEAD"),
    "utf8",
  ),
  refs: gitIn(cwd, "for-each-ref", "--format=%(refname) %(objectname)")
    .split("\n")
    .filter((line) => !line.startsWith("refs/t3/")),
  index: gitIn(cwd, "ls-files", "--stage", "-v"),
  stash: gitIn(cwd, "stash", "list"),
  status: gitIn(cwd, "status", "--porcelain=v2", "--branch", "--untracked-files=all"),
  worktrees: gitIn(cwd, "worktree", "list", "--porcelain"),
});

export const stepRefs = (cwd: string) =>
  gitIn(cwd, "for-each-ref", "--format=%(refname)", "refs/t3/")
    .split("\n")
    .filter((ref) => ref.includes("-step-"));

const layerGit = CheckpointStore.layer.pipe(
  Layer.provideMerge(VcsDriverRegistry.layer),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(
    ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "run-steps-state-" }),
  ),
);

export const layerRunSteps = (
  options?: Parameters<typeof RunStepRecorder.make>[0],
  beforeStepCapture?: Effect.Effect<void>,
) =>
  StepSearch.layer.pipe(
    Layer.provideMerge(RunSteps.layer),
    Layer.provideMerge(
      Layer.effect(
        RunStepRecorder.RunStepRecorder,
        RunStepRecorder.make({ restFactor: 0, budget: "10 minutes", ...options }),
      ),
    ),
    Layer.provideMerge(CheckpointService.layer),
    Layer.provideMerge(ProjectionStore.layer),
    Layer.provideMerge(
      Layer.mergeAll(
        SqlitePersistence.layerMemory,
        beforeStepCapture === undefined
          ? layerGit
          : Layer.effect(
              CheckpointStore.CheckpointStore,
              Effect.map(CheckpointStore.CheckpointStore, (store) => ({
                ...store,
                captureCheckpoint: (input) =>
                  input.checkpointRef.includes("-step-")
                    ? Effect.andThen(beforeStepCapture, store.captureCheckpoint(input))
                    : store.captureCheckpoint(input),
              })),
            ).pipe(Layer.provideMerge(layerGit)),
        IdAllocator.layer,
        ProcessRunner.layer,
        workspaceFoldersTestLayer(),
      ),
    ),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

/**
 * One chat with a running first turn in `cwd`, whose steps the test makes. A real turn starts
 * without its files when saving them takes too long; `retries` keeps tests from depending on that.
 */
export const startRun = Effect.fn("startRun")(function* (name: string, cwd: string, retries = 20) {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const checkpoints = yield* CheckpointService.CheckpointServiceV2;
  const recorder = yield* RunStepRecorder.RunStepRecorder;
  const threadId = ThreadId.make(`thread:${name}`);
  const runId = RunId.make(`run:${name}`);
  const now = yield* DateTime.now;
  const run = makeRun(threadId, runId, now, { status: "running" });
  const scope = makeCheckpointScope(threadId, CheckpointScopeId.make(`scope:${name}`), now, {
    runId,
    providerThreadId: ProviderThreadId.make(`provider:${name}`),
    cwd,
  });
  yield* projections.apply(threadCreatedEvent(`event:${name}:thread`, makeThread(threadId, now)));
  yield* projections.apply(runEvent(`event:${name}:run`, "run.updated", run, now));
  yield* projections.apply(checkpointScopeCreatedEvent(`event:${name}:scope`, scope, now));
  let attempts = 0;
  yield* Effect.suspend(() => {
    attempts += 1;
    return checkpoints.captureBaseline({ scope, ordinalWithinScope: 0 });
  }).pipe(Effect.retry({ times: retries }));
  let ordinal = 0;

  const finish = Effect.fn("startRun.finish")(function* (
    input: string,
    exitCode = 0,
    type: "command_execution" | "file_search" = "command_execution",
  ) {
    ordinal += 1;
    const at = yield* DateTime.now;
    const itemId = TurnItemId.make(`item:${name}:${String(ordinal).padStart(4, "0")}`);
    const shared = {
      runId,
      ordinal,
      status: exitCode === 0 ? ("completed" as const) : ("failed" as const),
    };
    const event = turnItemUpdatedEvent(
      `event:${itemId}`,
      type === "command_execution"
        ? makeTurnItem(threadId, itemId, at, { ...shared, type, input, exitCode })
        : makeTurnItem(threadId, itemId, at, { ...shared, type, pattern: input, results: [] }),
    );
    yield* projections.apply(event);
    yield* recorder.observe(event);
    return itemId;
  });
  /** Ends a step and waits for its snapshot. */
  const step = (input: string, exitCode?: number, type?: "command_execution" | "file_search") =>
    finish(input, exitCode, type).pipe(Effect.tap(() => recorder.settled(threadId)));
  const end = Effect.fn("startRun.end")(function* (status: "completed" | "rolled_back") {
    const at = yield* DateTime.now;
    const event = runEvent(
      `event:${name}:${status}`,
      "run.updated",
      { ...run, status, completedAt: at },
      at,
    );
    yield* projections.apply(event);
    yield* recorder.observe(event);
    yield* recorder.settled(threadId);
  });
  return { threadId, runId, scope, attempts, finish, step, end };
});
