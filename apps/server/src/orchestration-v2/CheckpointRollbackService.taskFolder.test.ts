// oxlint-disable effecttsgo/node-builtin-import -- runs a shown command the way a person pastes it
import * as NodeChildProcess from "node:child_process";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as ServerConfig from "../config.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";
import {
  layerTaskFoldersWithGit,
  taskFoldersTestProjectId as projectId,
  type TaskFoldersTestState,
} from "../workspace/TaskFolders.testkit.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";
import { AgentFolderAccess } from "./AgentFolderAccess.ts";
import * as CheckpointCaptureService from "./CheckpointCaptureService.ts";
import * as CheckpointRollbackService from "./CheckpointRollbackService.ts";
import * as CheckpointService from "./CheckpointService.ts";
import {
  FolderPrograms,
  FolderProgramsRunningError,
  type FolderProgramsShape,
} from "./FolderPrograms.ts";
import type { AgentProgramsAnswer } from "@t3tools/contracts/agentPrograms";
import * as EventSink from "./EventSink.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { makeProviderThread, makeRun, makeThread } from "../../testkit/PersistenceFixtures.ts";
import { makeRollbackAdapter, makeRootTurnNode } from "../../testkit/CheckpointFixtures.ts";

const threadId = ThreadId.make("thread:task-folder-rewind");
const providerThreadId = ProviderThreadId.make("provider-thread:task-folder-rewind");
const providerInstanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const modelSelection = { instanceId: providerInstanceId, model: "test" };
const branch = "feature/rewind";

interface Options {
  /** The project folder is a repository, so the task folder checks it out; otherwise it is linked. */
  readonly projectIsRepository: boolean;
  /** Every agent that ever worked in the folders had full access. */
  readonly alwaysFullAccess?: boolean;
  /** The agent cannot give back messages it forgot, as Codex. */
  readonly conversationIsCut?: boolean;
}

/** What the test supplies before the layer is built; the last commit's events land in `committed`. */
interface State extends TaskFoldersTestState {
  readonly committed: Array<OrchestrationV2DomainEvent>;
  onRollbackThread?: () => Effect.Effect<void>;
  onPrepareRollback?: () => Effect.Effect<void>;
  prepareFolders?: FolderProgramsShape["prepare"];
  runningPrograms?: FolderProgramsShape["running"];
}

const layerFor = (state: State, options: Options) => {
  const layerNode = NodeServices.layer;
  const layerConfig = Layer.effect(
    ServerConfig.ServerConfig,
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const config = yield* ServerConfig.ServerConfig;
      const base = yield* fileSystem.realPath(
        yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-rewind-worktrees-" }),
      );
      const real = path.join(base, "real");
      yield* fileSystem.makeDirectory(real);
      return { ...config, worktreesDir: real };
    }),
  ).pipe(
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-rewind-" })),
    Layer.provide(layerNode),
  );
  const layerGit = GitVcsDriver.layer.pipe(
    Layer.provideMerge(layerConfig),
    Layer.provideMerge(layerNode),
  );
  const layerTaskFolders = layerTaskFoldersWithGit(state).pipe(Layer.provide(layerGit));
  const layerDatabase = SqlitePersistence.layerMemory;
  const layerProjects = ProjectStore.layer.pipe(Layer.provide(layerDatabase));
  const layerRuntime = ProviderReplayHarness.layerWithRegistry(
    { name: "checkpoint-rollback-task-folder" },
    ProviderAdapterRegistry.layerFromAdapters([
      makeRollbackAdapter({
        instanceId: providerInstanceId,
        driver,
        onRollbackThread: () => state.onRollbackThread?.() ?? Effect.void,
        ...(options.conversationIsCut
          ? { onPrepareRollback: () => state.onPrepareRollback?.() ?? Effect.void }
          : {}),
      }),
    ]),
    {
      databaseLayer: layerDatabase,
      runEffectWorker: false,
      settings: {
        providerInstances: {
          [providerInstanceId]: { driver, enabled: true },
        },
      },
    },
  ).pipe(Layer.provide(NodeCrypto.layer), Layer.provide(layerNode));
  const layerVcs = VcsDriverRegistry.layer.pipe(
    Layer.provide(VcsProcess.layer.pipe(Layer.provide(layerNode))),
  );
  const layerCheckpointStore = CheckpointStore.layer.pipe(
    Layer.provide(layerVcs),
    Layer.provide(layerNode),
  );
  const layerCheckpoints = Layer.fresh(CheckpointService.layer).pipe(
    Layer.provide(
      Layer.mergeAll(
        IdAllocator.layer,
        layerNode,
        layerCheckpointStore,
        WorkspaceFolders.layer.pipe(
          Layer.provide(Layer.mergeAll(layerProjects, layerTaskFolders, layerGit)),
        ),
      ),
    ),
  );
  const { committed } = state;
  const layerEventSink = Layer.effect(
    EventSink.EventSinkV2,
    Effect.gen(function* () {
      const realSink = yield* EventSink.EventSinkV2;
      return EventSink.EventSinkV2.of({
        ...realSink,
        commitCommand: (input) =>
          realSink.commitCommand(input).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                committed.splice(0, committed.length, ...input.events);
              }),
            ),
          ),
        write: (input) =>
          realSink.write(input).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                committed.splice(0, committed.length, ...input.events);
              }),
            ),
          ),
      });
    }),
  ).pipe(Layer.provide(layerRuntime));
  const layerWorkflow = GitWorkflow.layerGitOnly.pipe(
    Layer.provide(layerVcs),
    Layer.provide(layerGit),
    Layer.provide(layerNode),
  );
  return Layer.mergeAll(
    layerGit,
    layerTaskFolders,
    layerRuntime,
    layerCheckpoints,
    IdAllocator.layer,
    Layer.fresh(CheckpointCaptureService.layer).pipe(
      Layer.provide(
        Layer.mergeAll(
          layerRuntime,
          layerCheckpoints,
          layerEventSink,
          IdAllocator.layer,
          ThreadCommandExecutor.layer,
        ),
      ),
    ),
    Layer.fresh(CheckpointRollbackService.layer).pipe(
      Layer.provide(
        Layer.succeed(AgentFolderAccess, {
          note: () => Effect.void,
          foldersOf: () => Effect.succeed([]),
          alwaysFull: () => Effect.succeed(options.alwaysFullAccess === true),
        }),
      ),
      Layer.provide(
        Layer.succeed(FolderPrograms, {
          ...FolderPrograms.defaultValue(),
          prepare: (...input) => state.prepareFolders?.(...input) ?? Effect.void,
          running: (folders) => state.runningPrograms?.(folders) ?? Effect.succeed([]),
        }),
      ),
      Layer.provide(
        Layer.mergeAll(
          layerRuntime,
          layerCheckpoints,
          layerEventSink,
          layerWorkflow,
          IdAllocator.layer,
          layerProjects,
          layerTaskFolders,
          layerConfig,
          layerNode,
          ServerSettings.layerTest(),
          ThreadCommandExecutor.layer,
        ),
      ),
    ),
  ).pipe(Layer.provideMerge(NodeCrypto.layer));
};

/**
 * A worktree thread of a project tracking the `api` and `web` repositories, on real Git. `api`
 * sits inside the project folder and `web` beside it.
 */
const taskFolderThread = Effect.fn(function* (state: State, options: Options) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const taskFolders = yield* TaskFolders.TaskFolders;
  const checkpoints = yield* CheckpointService.CheckpointServiceV2;
  const capture = yield* CheckpointCaptureService.CheckpointCaptureServiceV2;
  const rollbacks = yield* CheckpointRollbackService.CheckpointRollbackServiceV2;
  const ids = yield* IdAllocator.IdAllocatorV2;
  const { committed } = state;
  const now = yield* DateTime.now;
  const tmp = yield* fileSystem.realPath(
    yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-rewind-" }),
  );
  const run = (cwd: string, ...args: ReadonlyArray<string>) =>
    git.execute({ operation: "rewind-test", cwd, args }).pipe(
      Effect.map((result) => result.stdout.trim()),
      Effect.orDie,
    );
  const write = (file: string, contents: string) =>
    fileSystem
      .makeDirectory(path.dirname(file), { recursive: true })
      .pipe(Effect.andThen(fileSystem.writeFileString(file, contents)), Effect.orDie);
  const read = (file: string) =>
    fileSystem.readFileString(file).pipe(Effect.orElseSucceed(() => null));
  const repository = Effect.fnUntraced(function* (folder: string) {
    yield* write(path.join(folder, "README.md"), "start\n");
    yield* run(folder, "init", "-b", "main");
    yield* run(folder, "config", "user.email", "rewind@example.test");
    yield* run(folder, "config", "user.name", "Rewind");
    yield* run(folder, "add", ".");
    yield* run(folder, "commit", "-m", "initial");
  });
  const shop = path.join(tmp, "shop");
  yield* write(path.join(shop, "AGENTS.md"), "rules\n");
  if (options.projectIsRepository) yield* repository(shop);
  yield* repository(path.join(shop, "api"));
  yield* repository(path.join(tmp, "web"));
  state.workspaceRoot = shop;
  state.trackedFolders = [
    { path: path.join(shop, "api"), name: "api" },
    { path: path.join(tmp, "web"), name: "web" },
  ];
  const plan = yield* taskFolders.plan({ projectId });
  // On the live clock a new worktree swaps in a refreshed index a second later, briefly holding
  // index.lock; a rewind landing then fails. The test clock keeps that refresh in the foreground.
  const { taskFolder } = yield* taskFolders
    .create({
      plan: plan!,
      branch,
      projectStart: { refName: "main", baseRefName: "main" },
      startFromOrigin: false,
      projectCommands: "permitted",
    })
    .pipe(Effect.provide(TestClock.layer()));
  const worktreePath = taskFolder.projectPath;
  const folders = {
    shop: worktreePath,
    api: path.join(worktreePath, "api"),
    web: path.join(taskFolder.root, "web"),
  };

  const rootScope = yield* checkpoints.prepareRootRunScope({
    threadId,
    runId: RunId.make("run:rewind:1"),
    rootNodeId: NodeId.make("node:rewind:1"),
    providerThreadId,
    cwd: worktreePath,
    createdAt: now,
  });
  let sequence = 0;
  type EventInput<Event = OrchestrationV2DomainEvent> = Event extends OrchestrationV2DomainEvent
    ? Omit<Event, "id" | "occurredAt" | "threadId">
    : never;
  const apply = (event: EventInput) =>
    store
      .apply({
        ...event,
        id: EventId.make(`event:rewind:${sequence++}`),
        threadId,
        occurredAt: now,
      } as OrchestrationV2DomainEvent)
      .pipe(Effect.orDie);
  yield* apply({
    type: "thread.created",
    payload: makeThread(threadId, now, {
      projectId,
      title: "Rewind",
      providerInstanceId,
      modelSelection,
      branch,
      worktreePath,
      activeProviderThreadId: providerThreadId,
    }),
  });
  yield* apply({
    type: "provider-thread.updated",
    payload: makeProviderThread(threadId, providerThreadId, now, {
      driver,
      providerInstanceId,
      providerSessionId: ProviderSessionId.make("provider-session:rewind"),
    }),
  });
  yield* apply({ type: "checkpoint-scope.created", payload: rootScope });

  /** One turn: baseline, the turn's edits, then the capture. Returns the files each folder recorded. */
  const turn = Effect.fnUntraced(function* (ordinal: number, edits: Effect.Effect<void>) {
    const key = String(ordinal);
    const runId = RunId.make(`run:rewind:${key}`);
    const nodeId = NodeId.make(`node:rewind:${key}`);
    const attemptId = RunAttemptId.make(`attempt:rewind:${key}`);
    const turnId = ProviderTurnId.make(`turn:rewind:${key}`);
    yield* apply({
      type: "run.created",
      payload: makeRun(threadId, runId, now, {
        ordinal,
        providerInstanceId,
        modelSelection,
        providerThreadId,
        userMessageId: MessageId.make(`message:rewind:${key}`),
        rootNodeId: nodeId,
        activeAttemptId: attemptId,
        status: "waiting",
      }),
    });
    yield* apply({
      type: "node.updated",
      payload: {
        ...makeRootTurnNode(threadId, runId, nodeId, rootScope.id, providerThreadId, now, {
          status: "waiting",
        }),
        providerTurnId: turnId,
      },
    });
    yield* apply({
      type: "run-attempt.created",
      runId,
      payload: {
        id: attemptId,
        runId,
        attemptOrdinal: 1,
        rootNodeId: nodeId,
        providerInstanceId,
        providerThreadId,
        providerTurnId: turnId,
        reason: "initial",
        status: "completed",
        startedAt: now,
        completedAt: now,
      },
    });
    yield* apply({
      type: "provider-turn.updated",
      payload: {
        id: turnId,
        providerThreadId,
        nodeId,
        runAttemptId: attemptId,
        nativeTurnRef: { driver, nativeId: `native-turn:${key}`, strength: "strong" },
        ordinal,
        status: "completed",
        startedAt: now,
        completedAt: now,
      },
    });
    yield* checkpoints
      .captureBaseline({
        scope: rootScope,
        ordinalWithinScope: ordinal - 1,
        thread: { projectId, worktreePath },
      })
      .pipe(Effect.orDie);
    yield* edits;
    yield* capture.execute({ threadId, runId, scopeId: rootScope.id }).pipe(Effect.orDie);
    const scopes = yield* recordedScopes;
    return Object.fromEntries(
      committed.flatMap((event) =>
        event.type === "checkpoint.captured" && event.payload.runId !== null
          ? [
              [
                scopes.get(event.payload.scopeId) ?? "shop",
                event.payload.files.map((file) => file.path),
              ],
            ]
          : [],
      ),
    );
  });
  const records = store
    .getThreadRecords(threadId, ["runs", "checkpoints", "checkpointScopes"])
    .pipe(Effect.orDie);
  const recordedScopes = records.pipe(
    Effect.map(
      ({ checkpointScopes }) =>
        new Map(
          checkpointScopes.flatMap((scope) =>
            scope.label === undefined ? [] : [[scope.id, scope.label] as const],
          ),
        ),
    ),
  );
  /** Rewinds to the end of run `ordinal`, restoring files. */
  const rewind = Effect.fnUntraced(function* (
    ordinal: number,
    requestId?: CommandId,
    options: Pick<
      Parameters<typeof rollbacks.execute>[0],
      "progress" | "interrupted" | "setProgress" | "restoreFiles" | "programsAnswer"
    > = {},
  ) {
    const checkpointId = yield* ids.allocate
      .checkpoint({ checkpointScopeId: rootScope.id, name: String(ordinal) })
      .pipe(Effect.orDie);
    yield* rollbacks.execute({
      threadId,
      providerThreadId,
      checkpointId,
      scopeId: rootScope.id,
      ...(requestId === undefined ? {} : { requestId }),
      ...options,
    });
  });
  /** Run statuses by ordinal, and each folder's checkpoint statuses by ordinal. */
  const recorded = Effect.gen(function* () {
    const { runs, checkpoints: all } = yield* records;
    const scopes = yield* recordedScopes;
    const statuses: Record<string, Record<number, string>> = {};
    for (const checkpoint of all) {
      (statuses[scopes.get(checkpoint.scopeId) ?? "shop"] ??= {})[checkpoint.ordinalWithinScope] =
        checkpoint.status;
    }
    return {
      runs: runs.toSorted((left, right) => left.ordinal - right.ordinal).map((run) => run.status),
      checkpoints: statuses,
    };
  });
  return {
    path,
    fileSystem,
    run,
    write,
    read,
    folders,
    taskFolder,
    turn,
    rewind,
    undoFiles: (requestId: CommandId, programsAnswer?: AgentProgramsAnswer) =>
      rollbacks.undoFiles({ threadId, requestId, programsAnswer }),
    onRunningPrograms: (hook: FolderProgramsShape["running"]) => {
      state.runningPrograms = hook;
    },
    onRollbackThread: (hook: () => Effect.Effect<void>) => {
      state.onRollbackThread = hook;
    },
    onPrepareRollback: (hook: () => Effect.Effect<void>) => {
      state.onPrepareRollback = hook;
    },
    onPrepareFolders: (hook: FolderProgramsShape["prepare"]) => {
      state.prepareFolders = hook;
    },
    recorded,
    records,
    apply,
  };
});

const withThread = <A, E>(
  options: Options,
  test: (
    thread: Effect.Success<ReturnType<typeof taskFolderThread>>,
  ) => Effect.Effect<A, E, Layer.Success<ReturnType<typeof layerFor>>>,
) => {
  const state: State = { workspaceRoot: "/unset", trackedFolders: [], thread: null, committed: [] };
  return taskFolderThread(state, options).pipe(
    Effect.flatMap(test),
    Effect.provide(layerFor(state, options)),
    Effect.scoped,
  );
};

it.live("rewinds the project folder and every repository a discarded turn changed", () =>
  withThread({ projectIsRepository: true }, (thread) =>
    Effect.gen(function* () {
      const { path, folders, write, read } = thread;
      const file = (folder: keyof typeof folders, name = "a.txt") =>
        path.join(folders[folder], name);
      yield* thread.turn(
        1,
        Effect.all([write(file("shop"), "1"), write(file("api"), "1"), write(file("web"), "1")]),
      );
      yield* thread.turn(2, Effect.all([write(file("shop"), "2"), write(file("api"), "2")]));
      yield* thread.turn(
        3,
        Effect.all([
          write(file("shop", "new.txt"), "3"),
          write(file("api", "new.txt"), "3"),
          write(file("web"), "3"),
        ]),
      );

      yield* thread.rewind(1);

      assert.deepEqual(
        yield* Effect.all([
          read(file("shop")),
          read(file("shop", "new.txt")),
          read(file("api")),
          read(file("api", "new.txt")),
          read(file("web")),
        ]),
        ["1", null, "1", null, "1"],
      );
      // The project folder's restore left the worktree inside it checked out.
      assert.equal(yield* thread.run(folders.api, "rev-parse", "--abbrev-ref", "HEAD"), branch);
      const recorded = yield* thread.recorded;
      assert.deepEqual(recorded.runs, ["completed", "rolled_back", "rolled_back"]);
      assert.deepEqual(recorded.checkpoints, {
        shop: { 0: "ready", 1: "ready", 2: "stale", 3: "stale" },
        api: { 0: "ready", 1: "ready", 2: "stale", 3: "stale" },
        web: { 0: "ready", 1: "ready", 2: "stale", 3: "stale" },
      });

      // The next turn starts from what the rewind restored, in every folder.
      assert.deepEqual(yield* thread.turn(4, write(file("api"), "again")), {
        shop: [],
        api: ["a.txt"],
      });
    }),
  ),
);

it.live("keeps the files a rewind replaced, and puts them back and forth", () =>
  withThread({ projectIsRepository: true }, (thread) =>
    Effect.gen(function* () {
      const { shop, api } = thread.folders;
      const file = thread.path.join(shop, "a.txt");
      const own = thread.path.join(api, "own.txt");
      const files = Effect.all([thread.read(file), thread.read(own)]);
      yield* thread.turn(1, Effect.all([thread.write(file, "1"), thread.write(`${own}.1`, "1")]));
      yield* thread.turn(2, thread.write(file, "2"));
      yield* thread.write(file, "by hand");
      yield* thread.write(own, "by hand");

      const requestId = CommandId.make("command:rewind-kept");
      yield* thread.rewind(1, requestId);
      assert.deepEqual(yield* files, ["1", null]);
      yield* thread.write(file, "edited since");

      yield* thread.undoFiles(requestId);
      assert.deepEqual(yield* files, ["by hand", "by hand"]);
      assert.isTrue((yield* thread.records).thread.rollbackUndo?.undone);
      assert.deepEqual((yield* thread.recorded).runs, ["completed", "rolled_back"]);

      yield* thread.undoFiles(requestId);
      assert.deepEqual(yield* files, ["edited since", null]);
      assert.isFalse((yield* thread.records).thread.rollbackUndo?.undone);

      const stale = yield* Effect.flip(thread.undoFiles(CommandId.make("command:other")));
      assert.include(stale.message, "no longer");
    }),
  ),
);

it.live("undoes a rewind only in the folder where the chat still works", () =>
  withThread({ projectIsRepository: true }, (thread) =>
    Effect.gen(function* () {
      const { shop } = thread.folders;
      const file = thread.path.join(shop, "a.txt");
      yield* thread.turn(1, thread.write(file, "1"));
      yield* thread.turn(2, thread.write(file, "2"));
      const requestId = CommandId.make("command:rewind-moved");
      yield* thread.rewind(1, requestId);
      const { thread: now } = yield* thread.records;
      yield* thread.apply({
        type: "thread.metadata-updated",
        payload: { ...now, worktreePath: thread.folders.api },
      });
      yield* thread.write(file, "another chat");

      const error = yield* Effect.flip(thread.undoFiles(requestId));
      assert.equal(error.reason, "moved");
      assert.equal(yield* thread.read(file), "another chat");

      yield* thread.apply({ type: "thread.metadata-updated", payload: now });
      yield* thread.undoFiles(requestId);
      assert.equal(yield* thread.read(file), "2");
    }),
  ),
);

it.live(
  "names running programs before it undoes a rewind, also where agents have full access",
  () =>
    withThread({ projectIsRepository: true, alwaysFullAccess: true }, (thread) =>
      Effect.gen(function* () {
        const file = thread.path.join(thread.folders.shop, "a.txt");
        yield* thread.turn(1, thread.write(file, "1"));
        yield* thread.turn(2, thread.write(file, "2"));
        const requestId = CommandId.make("command:rewind-programs");
        yield* thread.rewind(1, requestId);
        const program = {
          pid: 7,
          startedAt: "1",
          name: "npm run dev",
          command: "npm run dev",
          chat: "Shop",
          since: "2026-01-01T00:00:00.000Z",
        };
        thread.onRunningPrograms(() => Effect.succeed([program]));

        const error = yield* Effect.flip(thread.undoFiles(requestId));
        assert.deepEqual(error.programs, [program]);
        assert.equal(yield* thread.read(file), "1");

        yield* thread.undoFiles(requestId, { stop: [{ pid: 7, startedAt: "1" }] });
        assert.equal(yield* thread.read(file), "2");
      }),
    ),
);

it.live("a rewind cut off after its restore keeps edits made since, also when it is retried", () =>
  withThread({ projectIsRepository: true }, (thread) =>
    Effect.gen(function* () {
      const file = thread.path.join(thread.folders.shop, "a.txt");
      yield* thread.turn(1, thread.write(file, "1"));
      yield* thread.turn(2, thread.write(file, "2"));
      const reached: Array<string> = [];
      yield* thread
        .rewind(1, undefined, {
          progress: "requested",
          setProgress: (progress) => {
            reached.push(progress);
            return progress === "files-restored" ? Effect.die("server stopped") : Effect.void;
          },
        })
        .pipe(Effect.exit);
      assert.deepEqual(reached, ["files", "files-restored"]);
      assert.equal(yield* thread.read(file), "1");
      yield* thread.write(file, "edited since");

      yield* thread.rewind(1, undefined, { progress: "files", interrupted: true });
      assert.equal(yield* thread.read(file), "edited since");
      assert.deepEqual((yield* thread.recorded).runs, ["completed", "completed"]);

      yield* thread.rewind(1, undefined, { progress: "files-restored" });
      assert.equal(yield* thread.read(file), "edited since");
      assert.deepEqual((yield* thread.recorded).runs, ["completed", "rolled_back"]);
    }),
  ),
);

it.live("prepares every folder with the person's answer before it writes files", () =>
  withThread({ projectIsRepository: true }, (thread) =>
    Effect.gen(function* () {
      const file = thread.path.join(thread.folders.shop, "a.txt");
      yield* thread.turn(1, thread.write(file, "1"));
      yield* thread.turn(2, thread.write(file, "2"));
      const steps: Array<unknown> = [];
      const answer = { stop: [{ pid: 7, startedAt: "1" }] };
      thread.onRollbackThread(() => Effect.sync(() => steps.push("conversation")));
      thread.onPrepareFolders((folders, options) =>
        thread
          .read(file)
          .pipe(Effect.map((text) => steps.push({ folders: folders.length, ...options, text }))),
      );

      yield* thread.rewind(1, undefined, { restoreFiles: false });
      assert.deepEqual(steps, ["conversation"]);
      yield* thread.turn(3, thread.write(file, "3"));
      steps.length = 0;

      yield* thread.rewind(1, undefined, { programsAnswer: answer });

      const prepared = { folders: 3, answer, threadId, text: "3" };
      assert.deepEqual(steps, [prepared, prepared, "conversation", prepared]);
      assert.equal(yield* thread.read(file), "1");
    }),
  ),
);

it.live(
  "says that the agent forgot the messages when a program starts after that, and finishes",
  () =>
    withThread({ projectIsRepository: true }, (thread) =>
      Effect.gen(function* () {
        const file = thread.path.join(thread.folders.shop, "a.txt");
        yield* thread.turn(1, thread.write(file, "1"));
        yield* thread.turn(2, thread.write(file, "2"));
        let conversations = 0;
        const program = {
          pid: 7,
          startedAt: "1",
          name: "npm run dev",
          command: "npm run dev",
          chat: "Shop",
          since: "2026-01-01T00:00:00.000Z",
        };
        thread.onRollbackThread(() => Effect.sync(() => conversations++));
        thread.onPrepareFolders((_folders, { answer } = {}) =>
          conversations === 1 && answer === undefined
            ? Effect.fail(new FolderProgramsRunningError({ programs: [program] }))
            : Effect.void,
        );

        const error = yield* Effect.flip(thread.rewind(1));

        assert.equal(conversations, 1);
        assert.isTrue(CheckpointRollbackService.rollbackFailureAfterConversation(error));
        assert.deepEqual(CheckpointRollbackService.rollbackFailurePrograms(error), [program]);
        assert.equal(
          CheckpointRollbackService.rollbackFailureClientMessage(error),
          "The agent has forgotten the later messages, but no files were undone. Rewind again to finish. These programs still run and can change this folder: npm run dev.",
        );
        assert.equal(yield* thread.read(file), "2");

        yield* thread.rewind(1, undefined, {
          programsAnswer: { stop: [{ pid: 7, startedAt: "1" }] },
        });
        assert.equal(yield* thread.read(file), "1");
        assert.deepEqual((yield* thread.recorded).runs, ["completed", "rolled_back"]);
      }),
    ),
);

it.live("changes nothing and names the programs when one keeps running", () =>
  withThread({ projectIsRepository: true }, (thread) =>
    Effect.gen(function* () {
      const file = thread.path.join(thread.folders.shop, "a.txt");
      yield* thread.turn(1, thread.write(file, "1"));
      yield* thread.turn(2, thread.write(file, "2"));
      let conversations = 0;
      thread.onRollbackThread(() => Effect.sync(() => conversations++));
      const program = {
        pid: 7,
        startedAt: "1",
        name: "npm run dev",
        command: "npm run dev",
        chat: "Shop",
        since: "2026-01-01T00:00:00.000Z",
      };
      thread.onPrepareFolders(() =>
        Effect.fail(new FolderProgramsRunningError({ programs: [program] })),
      );

      const error = yield* Effect.flip(thread.rewind(1));

      assert.deepEqual(CheckpointRollbackService.rollbackFailurePrograms(error), [program]);
      assert.equal(
        CheckpointRollbackService.rollbackFailureClientMessage(error),
        "No files were undone. These programs still run and can change this folder: npm run dev.",
      );
      assert.equal(conversations, 0);
      assert.isFalse(CheckpointRollbackService.rollbackFailureAfterConversation(error));
      assert.equal(yield* thread.read(file), "2");
      assert.deepEqual((yield* thread.recorded).runs, ["completed", "completed"]);
    }),
  ),
);

it.live("rewinds a linked project folder's repositories to how each was before the turn", () =>
  withThread({ projectIsRepository: false }, (thread) =>
    Effect.gen(function* () {
      const { path, folders, write, read } = thread;
      yield* thread.turn(1, write(path.join(folders.api, "a.txt"), "1"));
      yield* thread.turn(2, write(path.join(folders.api, "a.txt"), "2"));
      // The first turn to change web: it has no checkpoint at the turn the rewind goes back to.
      yield* thread.turn(3, write(path.join(folders.web, "a.txt"), "3"));
      assert.deepEqual((yield* thread.recorded).checkpoints, {
        shop: { 0: "missing", 1: "missing", 2: "missing", 3: "missing" },
        api: { 0: "ready", 1: "ready", 2: "ready" },
        web: { 2: "ready", 3: "ready" },
      });

      yield* thread.rewind(1);

      assert.deepEqual(
        yield* Effect.all([
          read(path.join(folders.api, "a.txt")),
          read(path.join(folders.web, "a.txt")),
          read(path.join(folders.web, "README.md")),
          read(path.join(folders.shop, "AGENTS.md")),
        ]),
        ["1", null, "start\n", "rules\n"],
      );
      assert.deepEqual((yield* thread.recorded).runs, ["completed", "rolled_back", "rolled_back"]);
      // A turn that changes only web lists web's file alone, against what the rewind left.
      assert.deepEqual(yield* thread.turn(4, write(path.join(folders.web, "b.txt"), "again")), {
        shop: [],
        web: ["b.txt"],
      });
    }),
  ),
);

it.live("names the repositories a rewind could not restore when a baseline is lost", () =>
  withThread({ projectIsRepository: false }, (thread) =>
    Effect.gen(function* () {
      const { path, folders, write, read } = thread;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      yield* thread.turn(1, write(path.join(folders.api, "a.txt"), "1"));
      yield* thread.turn(2, write(path.join(folders.api, "a.txt"), "2"));
      yield* thread.turn(3, write(path.join(folders.web, "a.txt"), "3"));
      // web's only record of how it was before turn 3 is lost.
      const { checkpoints, checkpointScopes } = yield* thread.records;
      const web = checkpointScopes.find((scope) => scope.label === "web")!;
      const baseline = checkpoints.find(
        (checkpoint) => checkpoint.scopeId === web.id && checkpoint.runId === null,
      )!;
      yield* thread.apply({
        type: "checkpoint.captured",
        nodeId: baseline.nodeId,
        payload: { ...baseline, status: "missing" },
      });
      const ran = checkpoints.find(
        (checkpoint) => checkpoint.scopeId === web.id && checkpoint.runId !== null,
      )!;
      yield* thread.apply({
        type: "checkpoint.captured",
        nodeId: ran.nodeId,
        payload: { ...ran, status: "ready" },
      });
      const requestId = CommandId.make("command:rewind:unrestored");

      yield* thread.rewind(1, requestId);

      assert.deepEqual(
        yield* Effect.all([
          read(path.join(folders.api, "a.txt")),
          read(path.join(folders.web, "a.txt")),
        ]),
        ["1", "3"],
      );
      assert.deepEqual((yield* store.getThread(threadId)).rollbackUnrestored, {
        requestId,
        repositories: ["web"],
      });
    }),
  ),
);

it.live.each([{ alwaysFullAccess: false }, { alwaysFullAccess: true }])(
  "restores a submodule only where every agent had full access: $alwaysFullAccess",
  ({ alwaysFullAccess }) =>
    withThread({ projectIsRepository: true, alwaysFullAccess }, (thread) =>
      Effect.gen(function* () {
        const { path, folders, write, read, run } = thread;
        const store = yield* ProjectionStore.ProjectionStoreV2;
        const name = "it's";
        yield* run(
          folders.shop,
          "-c",
          "protocol.file.allow=always",
          "submodule",
          "add",
          folders.web,
          name,
        );
        yield* run(folders.shop, "commit", "-m", "submodule");
        const inSubmodule = path.join(folders.shop, name, "README.md");
        const inMain = path.join(folders.shop, "a.txt");
        const edit = (contents: string) =>
          Effect.all([write(inMain, contents), write(inSubmodule, contents)]);
        yield* thread.turn(1, edit("1"));
        yield* thread.turn(2, edit("2"));
        const requestId = CommandId.make("command:rewind:submodule");

        yield* thread.rewind(1, requestId);

        const { rollbackUnrestored } = yield* store.getThread(threadId);
        assert.strictEqual(yield* read(inMain), "1");
        if (alwaysFullAccess) {
          assert.strictEqual(yield* read(inSubmodule), "1");
          assert.isUndefined(rollbackUnrestored);
          return;
        }
        assert.strictEqual(yield* read(inSubmodule), "2");
        assert.deepEqual(
          rollbackUnrestored?.submodules?.map((submodule) => submodule.path),
          [name],
        );
        const command = rollbackUnrestored!.submodules![0]!.command!;
        NodeChildProcess.execSync(command, { cwd: "/", stdio: "pipe" });
        assert.strictEqual(yield* read(inSubmodule), "1");
      }),
    ),
);

it.live("puts restored folders back when a later folder's restore fails", () =>
  withThread({ projectIsRepository: true }, (thread) =>
    Effect.gen(function* () {
      const { path, folders, write, read, taskFolder } = thread;
      const edit = (contents: string) =>
        Effect.all([
          write(path.join(folders.shop, "a.txt"), contents),
          write(path.join(folders.api, "a.txt"), contents),
          write(path.join(folders.web, "a.txt"), contents),
        ]);
      yield* thread.turn(1, edit("1"));
      yield* thread.turn(2, edit("2"));
      // Repositories restore in the order the task folder lists them: the last one's fails.
      const last = taskFolder.repositories.at(-1)!.worktreePath;
      const lock = path.resolve(
        last,
        yield* thread.run(last, "rev-parse", "--git-path", "index.lock"),
      );
      // Staged for a commit, then edited again.
      for (const cwd of Object.values(folders)) {
        yield* write(path.join(cwd, "staged.txt"), "staged");
        yield* thread.run(cwd, "add", "a.txt", "staged.txt");
        yield* write(path.join(cwd, "staged.txt"), "edited");
      }
      const staging = Effect.forEach(Object.values(folders), (cwd) =>
        Effect.all([
          thread.run(cwd, "ls-files", "--stage"),
          thread.run(cwd, "status", "--porcelain"),
        ]),
      );
      const before = yield* staging;
      // Inject the lock after preflight validation passes so checkpoints.restore hits it partway.
      let rollbackRan = false;
      thread.onRollbackThread(() =>
        Effect.sync(() => {
          rollbackRan = true;
        }).pipe(Effect.andThen(write(lock, ""))),
      );

      const failed = yield* thread.rewind(1).pipe(Effect.flip);

      assert.isTrue(rollbackRan);
      assert.equal(failed.reason, "unexpected-failure");
      assert.deepEqual(
        yield* Effect.all([
          read(path.join(folders.shop, "a.txt")),
          read(path.join(folders.api, "a.txt")),
          read(path.join(folders.web, "a.txt")),
        ]),
        ["2", "2", "2"],
      );
      assert.deepEqual(yield* staging, before);
      const recorded = yield* thread.recorded;
      assert.deepEqual(recorded.runs, ["completed", "completed"]);
      assert.deepEqual(recorded.checkpoints.api, { 0: "ready", 1: "ready", 2: "ready" });
    }),
  ),
);

it.live("keeps the agent's messages when the files cannot be restored", () =>
  withThread({ projectIsRepository: true, conversationIsCut: true }, (thread) =>
    Effect.gen(function* () {
      const file = thread.path.join(thread.folders.shop, "a.txt");
      yield* thread.turn(1, thread.write(file, "1"));
      yield* thread.turn(2, thread.write(file, "2"));
      const lock = thread.path.resolve(
        thread.folders.shop,
        yield* thread.run(thread.folders.shop, "rev-parse", "--git-path", "index.lock"),
      );
      const conversations: Array<string | null> = [];
      thread.onPrepareRollback(() => thread.write(lock, ""));
      thread.onRollbackThread(() =>
        thread.read(file).pipe(Effect.map((text) => conversations.push(text))),
      );

      yield* thread.rewind(1).pipe(Effect.flip);
      assert.deepEqual(conversations, []);
      assert.equal(yield* thread.read(file), "2");

      yield* thread.fileSystem.remove(lock);
      thread.onPrepareRollback(() => Effect.void);
      yield* thread.rewind(1);
      assert.deepEqual(conversations, ["1"]);
      assert.deepEqual((yield* thread.recorded).runs, ["completed", "rolled_back"]);
    }),
  ),
);

it.live("restores a task folder storage cleanup removed before rewinding it", () =>
  withThread({ projectIsRepository: true }, (thread) =>
    Effect.gen(function* () {
      const { path, folders, write, read, taskFolder, fileSystem } = thread;
      const taskFolders = yield* TaskFolders.TaskFolders;
      const edit = (contents: string) =>
        Effect.all([
          write(path.join(folders.api, "a.txt"), contents),
          write(path.join(folders.web, "a.txt"), contents),
        ]);
      yield* thread.turn(1, edit("1"));
      yield* thread.turn(2, edit("2"));
      yield* thread.run(folders.api, "switch", "-c", "feature/api");
      const removal = yield* taskFolders.remove({
        root: taskFolder.root,
        force: true,
        forget: false,
        resumeBranch: branch,
        projectCommands: "permitted",
      });
      assert.deepEqual(removal.kept, []);
      assert.isFalse(yield* fileSystem.exists(taskFolder.root));

      yield* thread.rewind(1);

      assert.deepEqual(
        yield* Effect.all([
          read(path.join(folders.shop, "AGENTS.md")),
          read(path.join(folders.api, "a.txt")),
          read(path.join(folders.web, "a.txt")),
        ]),
        ["rules\n", "1", "1"],
      );
      assert.equal(yield* thread.run(folders.web, "rev-parse", "--abbrev-ref", "HEAD"), branch);
      assert.equal(
        yield* thread.run(folders.api, "rev-parse", "--abbrev-ref", "HEAD"),
        "feature/api",
      );
      assert.equal(
        yield* thread.run(folders.api, "for-each-ref", "refs/t3/removed-worktrees/"),
        "",
      );
    }),
  ),
);

it.live("a second rewind does not name a repository the first rewind already restored", () =>
  withThread({ projectIsRepository: true }, (thread) =>
    Effect.gen(function* () {
      const { path, folders, write, read } = thread;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      yield* thread.turn(1, write(path.join(folders.api, "a.txt"), "1"));
      yield* thread.turn(2, write(path.join(folders.web, "a.txt"), "2"));
      yield* thread.rewind(0, CommandId.make("command:rewind:first"));
      assert.isUndefined((yield* store.getThread(threadId)).rollbackUnrestored);
      yield* thread.turn(3, write(path.join(folders.api, "a.txt"), "3"));

      yield* thread.rewind(0, CommandId.make("command:rewind:second"));

      assert.deepEqual(
        yield* Effect.all([
          read(path.join(folders.api, "a.txt")),
          read(path.join(folders.web, "a.txt")),
        ]),
        [null, null],
      );
      assert.isUndefined((yield* store.getThread(threadId)).rollbackUnrestored);
    }),
  ),
);

it.live("a rewind marks a discarded turn's failed repository snapshot stale", () =>
  withThread({ projectIsRepository: true }, (thread) =>
    Effect.gen(function* () {
      const { path, folders, write } = thread;
      yield* thread.turn(1, write(path.join(folders.api, "a.txt"), "1"));
      yield* thread.turn(2, write(path.join(folders.web, "a.txt"), "2"));
      // web's snapshot of turn 2 failed to capture.
      const { checkpoints, checkpointScopes } = yield* thread.records;
      const web = checkpointScopes.find((scope) => scope.label === "web")!;
      const ran = checkpoints.find(
        (checkpoint) => checkpoint.scopeId === web.id && checkpoint.runId !== null,
      )!;
      yield* thread.apply({
        type: "checkpoint.captured",
        nodeId: ran.nodeId,
        payload: { ...ran, status: "error" },
      });

      yield* thread.rewind(1);

      assert.equal((yield* thread.recorded).checkpoints.web?.[2], "stale");
    }),
  ),
);

it.live("a rewind marks a linked project folder's discarded root checkpoints stale", () =>
  withThread({ projectIsRepository: false }, (thread) =>
    Effect.gen(function* () {
      const { path, folders, write } = thread;
      yield* thread.turn(1, write(path.join(folders.api, "a.txt"), "1"));
      yield* thread.turn(2, write(path.join(folders.api, "a.txt"), "2"));
      yield* thread.turn(3, write(path.join(folders.api, "a.txt"), "3"));

      yield* thread.rewind(1);

      assert.deepEqual((yield* thread.recorded).checkpoints.shop, {
        0: "missing",
        1: "missing",
        2: "stale",
        3: "stale",
      });
    }),
  ),
);
