// oxlint-disable effecttsgo/node-builtin-import -- the test plays the agent that changes files on disk
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { assert, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { Project } from "@t3tools/contracts/project";
import type { RaceStart } from "@t3tools/contracts/swarm";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";

import {
  gitIn,
  layerRunSteps,
  personsGitState,
  startRun,
  temporaryFolder,
} from "../../testkit/RunStepFixtures.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as ResultHome from "../home/ResultHome.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as Swarms from "../swarm/Swarms.ts";
import * as StepBranch from "./StepBranch.ts";

const scope: McpInvocationScope = {
  environmentId: EnvironmentId.make("environment"),
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
  requestNamespace: "test",
  thread: undefined,
  client: undefined,
};
const agent = (model: string) => ({ instanceId: ProviderInstanceId.make("codex"), model });

const setUp = Effect.gen(function* () {
  const cwd = yield* temporaryFolder;
  const trees = yield* temporaryFolder;
  gitIn(cwd, "init", "-q", "-b", "main");
  NodeFS.writeFileSync(NodePath.join(cwd, "a.txt"), "start\n");
  gitIn(cwd, "add", ".");
  gitIn(cwd, "commit", "-qm", "first");
  const chat = yield* startRun("branch", cwd);
  NodeFS.writeFileSync(NodePath.join(cwd, "a.txt"), "good\n");
  NodeFS.writeFileSync(NodePath.join(cwd, "new.txt"), "untracked\n");
  const good = yield* chat.step("write good");
  NodeFS.writeFileSync(NodePath.join(cwd, "a.txt"), "bad\n");
  yield* chat.step("write bad");

  const launched: Array<ThreadLaunchService.ThreadLaunchInput> = [];
  const races: Array<RaceStart> = [];
  const failing = { launch: false, race: false };
  let created: { id: ThreadId; worktreePath: string | null; branch: string | null } | null = null;
  let sent = false;
  let made = 0;
  const continued: Array<Parameters<ResultHome.ResultHome["Service"]["continueFrom"]>[0]> = [];
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const newThreadId = ThreadId.make("thread:new");
  const layer = StepBranch.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- The thread to start is the output under test; launching has its own tests.
        Layer.mock(ThreadLaunchService.ThreadLaunchService)({
          launch: (input) =>
            Effect.suspend(() => {
              launched.push(input);
              const { workspaceStrategy: place } = input;
              created = { id: input.threadId!, worktreePath: null, branch: null };
              if (failing.launch) return Effect.die("The launch failed after the chat was made.");
              if (place.type === "existing_worktree") {
                created.worktreePath = place.worktreePath;
                created.branch = place.branch ?? null;
              }
              sent = input.initialMessage !== undefined;
              return Effect.succeed({
                threadId: input.threadId!,
                runId: null,
              } as unknown as ThreadLaunchService.ThreadLaunchResult);
            }),
        }),
        // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Reads go to the real projection; nothing may be dispatched for a first turn.
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadShell: () => Effect.sync(() => created as never),
          getThreadRecords: (threadId, fields) =>
            threadId === newThreadId
              ? Effect.sync(() => ({ messages: sent ? [{}] : [] }) as never)
              : projections.getThreadRecords(threadId, fields).pipe(Effect.orDie),
        }),
        // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- One project row is the input.
        Layer.mock(ProjectService.ProjectService)({
          getById: () =>
            Effect.succeedSome({ id: ProjectId.make("project"), workspaceRoot: cwd } as Project),
        }),
        // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Plain Git makes the worktree; Fox's own folders and caches have their tests.
        Layer.mock(GitWorkflowService.GitWorkflowService)({
          createWorktree: ({ refName, newRefName }) =>
            Effect.sync(() => {
              const path = NodePath.join(trees, made++ === 0 ? "tree" : `tree-${made}`);
              gitIn(cwd, "worktree", "add", "-q", "-b", newRefName!, path, refName);
              return { worktree: { path, refName: newRefName! } } as never;
            }),
          removeWorktree: ({ path }) =>
            Effect.sync(() => void gitIn(cwd, "worktree", "remove", "--force", path)),
        }),
        // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- What the copy began with is the output; ResultHome has its own tests.
        Layer.mock(ResultHome.ResultHome)({
          continueFrom: (input) => Effect.sync(() => void continued.push(input)),
        }),
        // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- The race that is asked for is the output under test.
        Layer.mock(Swarms.Swarms)({
          raceStart: (_scope, input) =>
            Effect.suspend(() => {
              if (failing.race) return Effect.die("No race.");
              races.push(input);
              return Effect.succeed({} as never);
            }),
        }),
      ),
    ),
  );
  const branches = yield* StepBranch.StepBranch.pipe(Effect.provide(layer));
  return {
    cwd,
    tree: NodePath.join(trees, "tree"),
    chat,
    good,
    branches,
    launched,
    races,
    continued,
    newThreadId,
    failing,
    trees,
  };
});

it.live("starts a new chat with the files of the step, and leaves the old one alone", () =>
  Effect.gen(function* () {
    const { cwd, tree, chat, good, branches, launched, continued, newThreadId } = yield* setUp;
    const { refs: _refs, worktrees: _worktrees, ...before } = personsGitState(cwd);
    const input = { ...chat, itemId: good, newThreadId, instructions: "Try it differently" };
    assert.deepEqual(yield* branches.branch(scope, input), { threadId: newThreadId });
    assert.equal(NodeFS.readFileSync(NodePath.join(tree, "a.txt"), "utf8"), "good\n");
    assert.equal(NodeFS.readFileSync(NodePath.join(tree, "new.txt"), "utf8"), "untracked\n");
    assert.equal(gitIn(tree, "rev-parse", "HEAD"), gitIn(cwd, "rev-parse", "HEAD"));
    assert.equal(launched[0]!.workspaceStrategy.type, "existing_worktree");
    assert.equal(continued[0]!.source, chat.threadId);
    assert.equal(continued[0]!.copy, tree);
    assert.equal(gitIn(cwd, "show", `${continued[0]!.files}:a.txt`), "good\n");
    assert.match(launched[0]!.initialMessage!.text, /^Try it differently\n[^]*1\. write good$/);
    const { refs: _r, worktrees: _w, ...after } = personsGitState(cwd);
    assert.deepEqual(after, before);
    assert.equal(NodeFS.readFileSync(NodePath.join(cwd, "a.txt"), "utf8"), "bad\n");

    yield* branches.branch(scope, input);
    assert.lengthOf(launched, 1);
  }).pipe(Effect.scoped, Effect.provide(layerRunSteps())),
);

it.live("races two agents from a clean checkout of the step", () =>
  Effect.gen(function* () {
    const { cwd, tree, chat, good, branches, launched, races, newThreadId } = yield* setUp;
    yield* branches.branch(scope, {
      ...chat,
      itemId: good,
      newThreadId,
      instructions: "Try it",
      race: [agent("one"), agent("two")],
    });
    assert.equal(gitIn(tree, "status", "--porcelain"), "");
    assert.equal(NodeFS.readFileSync(NodePath.join(tree, "a.txt"), "utf8"), "good\n");
    assert.equal(gitIn(tree, "rev-parse", "HEAD^"), gitIn(cwd, "rev-parse", "HEAD"));
    assert.isUndefined(launched[0]!.initialMessage);
    assert.equal(races[0]!.leadThreadId, newThreadId);
    assert.deepEqual(races[0]!.agents, [agent("one"), agent("two")]);
  }).pipe(Effect.scoped, Effect.provide(layerRunSteps())),
);

it.live("a second try starts the race that failed, in the chat and folder it already has", () =>
  Effect.gen(function* () {
    const { chat, good, branches, launched, races, newThreadId, failing, trees } = yield* setUp;
    const input = {
      ...chat,
      itemId: good,
      newThreadId,
      instructions: "Try it",
      race: [agent("one"), agent("two")],
    };
    failing.race = true;
    assert.isTrue(Exit.isFailure(yield* Effect.exit(branches.branch(scope, input))));
    failing.race = false;
    yield* branches.branch(scope, input);
    assert.lengthOf(races, 1);
    assert.equal(races[0]!.leadThreadId, newThreadId);
    assert.lengthOf(launched, 1);
    assert.deepEqual(NodeFS.readdirSync(trees), ["tree"]);
  }).pipe(Effect.scoped, Effect.provide(layerRunSteps())),
);

it.live("a second try sends the message to a chat that was made without it", () =>
  Effect.gen(function* () {
    const { chat, good, branches, launched, newThreadId, failing, trees } = yield* setUp;
    const input = { ...chat, itemId: good, newThreadId, instructions: "Try it" };
    failing.launch = true;
    assert.isTrue(Exit.isFailure(yield* Effect.exit(branches.branch(scope, input))));
    assert.deepEqual(NodeFS.readdirSync(trees), []);
    failing.launch = false;
    yield* branches.branch(scope, input);
    assert.lengthOf(launched, 2);
    assert.isTrue(launched[1]!.reuseExistingThread);
    assert.match(launched[1]!.initialMessage!.text, /^Try it/);
    assert.equal(NodeFS.readFileSync(NodePath.join(trees, "tree-2", "a.txt"), "utf8"), "good\n");
    yield* branches.branch(scope, input);
    assert.lengthOf(launched, 2);
  }).pipe(Effect.scoped, Effect.provide(layerRunSteps())),
);
