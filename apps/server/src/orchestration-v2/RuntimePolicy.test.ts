import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { EventId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ManagedPolicySummary } from "@t3tools/contracts/managedPolicy";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DEFAULT_RUNTIME_MODE, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import { BUILT_IN_DRIVERS } from "../provider/builtInDrivers.ts";
import {
  builtInAgentMatrix,
  full,
  matrixInstanceId,
  supervised,
} from "./BuiltInAgentMatrix.testkit.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as TaskFolderStore from "../workspace/TaskFolderStore.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";
import { type BotChat, BotChats } from "../bots/BotChats.ts";
import { CommanderNow } from "../commander/CommanderNow.ts";
import { AgentFolderAccess } from "./AgentFolderAccess.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";
import { controllable } from "../superAgent/SuperAgentMode.testkit.ts";
import * as AgentSourceControlEnvironment from "../sourceControl/AgentSourceControlEnvironment.ts";

const projectId = ProjectId.make("project:runtime-policy");
const providerInstanceId = ProviderInstanceId.make("codex");
const modelSelection = {
  instanceId: providerInstanceId,
  model: "gpt-5.5",
} satisfies ModelSelection;

function makeThread(input: {
  readonly now: DateTime.Utc;
  readonly worktreePath: string | null;
  readonly runtimeMode?: RuntimeMode;
}): OrchestrationV2AppThread {
  const threadId = ThreadId.make("thread:runtime-policy");
  return {
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId,
    title: "Runtime policy",
    providerInstanceId,
    modelSelection,
    runtimeMode: input.runtimeMode ?? "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: input.worktreePath,
    activeProviderThreadId: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: threadId,
    },
    forkedFrom: null,
    createdAt: input.now,
    updatedAt: input.now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
}

const grokInstanceId = ProviderInstanceId.make("grok");
const fullAccessOnlyInstanceId = ProviderInstanceId.make("full-access-only");
const antigravityInstanceId = ProviderInstanceId.make("antigravity");
const supportedRuntimeModesByInstance = new Map<ProviderInstanceId, ReadonlyArray<RuntimeMode>>([
  [fullAccessOnlyInstanceId, ["full-access"]],
  [grokInstanceId, ["approval-required", "auto", "full-access"]],
  [antigravityInstanceId, ["approval-required", "auto-accept-edits", "full-access"]],
]);
for (const row of builtInAgentMatrix) {
  if (row.advertised !== undefined) {
    supportedRuntimeModesByInstance.set(matrixInstanceId(row), row.advertised);
  }
}
const providerInstanceFor = (instanceId: ProviderInstanceId) =>
  ({
    snapshot: {
      getSnapshot: Effect.succeed({
        supportedRuntimeModes: supportedRuntimeModesByInstance.get(instanceId),
      } as ServerProvider),
    },
  }) as ProviderInstance;

const noWorkspace = { folders: [], extraRoots: [] };
const trackedWorkspace = {
  folders: [
    { name: "api", path: "/project-root/api", isGitRepository: true },
    { name: "docs", path: "/elsewhere/docs", isGitRepository: false },
  ],
  extraRoots: ["/elsewhere/docs"],
};

const layerWorkspaceFoldersTest = (onLookup?: () => void) =>
  Layer.succeed(
    WorkspaceFolders.WorkspaceFolders,
    WorkspaceFolders.WorkspaceFolders.of({
      forThread(input) {
        onLookup?.();
        return Effect.succeed(input.worktreePath === null ? trackedWorkspace : noWorkspace);
      },
      submodules: () => Effect.succeed([]),
      list: () => Effect.succeed({ folders: [] }),
      scan: () =>
        Effect.succeed({
          workspaceRoot: "/project-root",
          isGitRepository: false,
          codeWorkspaceFile: null,
          folders: [],
        }),
    }),
  );

function seededProjectStoreLayer(
  trackedFolders: ReadonlyArray<{ readonly name: string; readonly path: string }> = [],
) {
  const database = SqlitePersistence.layerMemory;
  const store = ProjectStore.layer.pipe(Layer.provide(database));
  return Layer.effect(
    ProjectStore.ProjectStoreV2,
    Effect.gen(function* () {
      const projects = yield* ProjectStore.ProjectStoreV2;
      yield* projects.apply({
        sequence: 1,
        eventId: EventId.make("event:runtime-policy:project"),
        type: "project.created",
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt: "2026-06-21T00:00:00.000Z",
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        payload: {
          projectId,
          title: "Project",
          workspaceRoot: "/project-root",
          defaultModelSelection: null,
          scripts: [],
          trackedFolders: [...trackedFolders],
          createdAt: "2026-06-21T00:00:00.000Z",
          updatedAt: "2026-06-21T00:00:00.000Z",
        },
      });
      return projects;
    }),
  ).pipe(Layer.provide(store), Layer.provideMerge(database), Layer.orDie);
}

const layerWithPolicy = (
  policy?: ManagedPolicySummary,
  options?: {
    readonly workspaceFolders?: Layer.Layer<WorkspaceFolders.WorkspaceFolders>;
    readonly agentEnvironment?: Layer.Layer<AgentSourceControlEnvironment.AgentSourceControlEnvironment>;
    readonly settings?: Parameters<typeof ServerSettings.layerTest>[0];
    readonly trackedFolders?: ReadonlyArray<{ readonly name: string; readonly path: string }>;
  },
) =>
  RuntimePolicy.layerFromProjectStore.pipe(
    Layer.provide(ServerSettings.layerTest(options?.settings ?? {}, policy)),
    Layer.provide(options?.agentEnvironment ?? AgentSourceControlEnvironment.layerNone),
    Layer.provide(options?.workspaceFolders ?? layerWorkspaceFoldersTest()),
    Layer.provide(
      Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
        getInstance: (instanceId) => Effect.succeed(providerInstanceFor(instanceId)),
        listInstances: Effect.succeed([]),
        listUnavailable: Effect.succeed([]),
        streamChanges: Stream.empty,
        subscribeChanges: Effect.never,
      }),
    ),
    Layer.provide(seededProjectStoreLayer(options?.trackedFolders)),
  );

const layerTest = layerWithPolicy();

it("has exactly one access matrix row per built-in driver before variants", () => {
  assert.deepEqual(
    builtInAgentMatrix
      .filter((row) => row.variant === undefined)
      .map((row) => row.driver)
      .sort(),
    BUILT_IN_DRIVERS.map((driver) => driver.driverKind).sort(),
  );
});

it.effect.each(builtInAgentMatrix)("built-in access matrix: $driver $variant", (row) =>
  Effect.gen(function* () {
    const policy = yield* RuntimePolicy.RuntimePolicyV2;
    const instanceId = matrixInstanceId(row);
    const selection = { instanceId, model: "fixture-model" };
    const thread = {
      ...makeThread({ now: yield* DateTime.now, worktreePath: "/work" }),
      providerInstanceId: instanceId,
      modelSelection: selection,
    };
    assert.equal(DEFAULT_RUNTIME_MODE, full);
    for (const mode of RuntimeMode.literals) {
      const resolve = policy.resolve({
        thread: { ...thread, runtimeMode: mode },
        modelSelection: selection,
        includeWorkspace: false,
      });
      const expected = row.resolved[mode];
      if (expected === undefined) {
        const error = yield* resolve.pipe(Effect.flip);
        assert.instanceOf(error, RuntimePolicy.RuntimePolicyUnsupportedModeError, mode);
        if (mode === supervised) {
          assert.include(error.message, "cannot ask for approval");
        }
      } else {
        const resolved = yield* resolve;
        assert.equal(resolved.runtimeMode, expected, mode);
      }
    }
  }).pipe(Effect.provide(layerTest)),
);

// The real folder resolution over a recorded task folder, for a project that tracks `/tracked/api`.
const layerTaskFolderDb = seededProjectStoreLayer([{ name: "api", path: "/tracked/api" }]);
const layerTaskFolderStore = TaskFolderStore.layer.pipe(
  Layer.provide(layerTaskFolderDb),
  Layer.provide(NodeServices.layer),
);
const layerRealGitDriver = GitVcsDriver.layer.pipe(
  Layer.provide(VcsProcess.layer),
  Layer.provide(
    ServerConfig.layerTest(process.cwd(), { prefix: "runtime-policy-" }).pipe(
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    ),
  ),
);
const layerTaskFolderPolicy = layerWithPolicy(undefined, {
  trackedFolders: [{ name: "api", path: "/tracked/api" }],
  workspaceFolders: WorkspaceFolders.layer.pipe(
    Layer.provide(Layer.mergeAll(layerTaskFolderStore, layerRealGitDriver, layerTaskFolderDb)),
    Layer.provide(NodeServices.layer),
    Layer.orDie,
  ),
}).pipe(Layer.provideMerge(layerTaskFolderStore));

it.effect("resolves the checkpoint root without walking the workspace until turn start", () => {
  let lookups = 0;
  const workspaceFolders = layerWorkspaceFoldersTest(() => {
    lookups++;
  });
  return Effect.gen(function* () {
    const policy = yield* RuntimePolicy.RuntimePolicyV2;
    const thread = makeThread({ now: yield* DateTime.now, worktreePath: null });
    const checkpoint = yield* policy.resolve({ thread, modelSelection, includeWorkspace: false });
    assert.equal(lookups, 0);
    assert.equal(checkpoint.cwd, "/project-root");
    assert.isUndefined(checkpoint.workspace);
    const turn = yield* policy.resolve({ thread, modelSelection });
    assert.equal(lookups, 1);
    assert.equal(turn.cwd, checkpoint.cwd);
    assert.deepEqual(turn.workspace, trackedWorkspace);
  }).pipe(Effect.provide(layerWithPolicy(undefined, { workspaceFolders })));
});

it.effect(
  "hands a turn its checkout's forge variables, kept secret until an adapter reads them",
  () => {
    const checkouts: Array<string> = [];
    const agentEnvironment = Layer.succeed(
      AgentSourceControlEnvironment.AgentSourceControlEnvironment,
      AgentSourceControlEnvironment.AgentSourceControlEnvironment.of({
        forCheckout: (cwd) =>
          Effect.sync(() => {
            checkouts.push(cwd);
            return { GH_TOKEN: Redacted.make("work-token") };
          }),
      }),
    );
    return Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const thread = makeThread({ now: yield* DateTime.now, worktreePath: null });
      const checkpoint = yield* policy.resolve({ thread, modelSelection, includeWorkspace: false });
      assert.isUndefined(checkpoint.environment);
      const turn = yield* policy.resolve({ thread, modelSelection });
      assert.deepEqual(checkouts, ["/project-root"]);
      assert.notInclude(JSON.stringify(turn), "work-token");
      assert.deepEqual(ProviderAdapter.runtimePolicyEnvironment(turn), { GH_TOKEN: "work-token" });
    }).pipe(Effect.provide(layerWithPolicy(undefined, { agentEnvironment })));
  },
);

it.effect("leaves a provider instance's own GitHub token in charge of its agents", () =>
  Effect.gen(function* () {
    const policy = yield* RuntimePolicy.RuntimePolicyV2;
    const thread = makeThread({ now: yield* DateTime.now, worktreePath: null });
    const turn = yield* policy.resolve({ thread, modelSelection });
    assert.isUndefined(turn.environment);
  }).pipe(
    Effect.provide(
      layerWithPolicy(undefined, {
        agentEnvironment: Layer.succeed(
          AgentSourceControlEnvironment.AgentSourceControlEnvironment,
          AgentSourceControlEnvironment.AgentSourceControlEnvironment.of({
            forCheckout: Effect.fn("test.forCheckout")(function* () {
              return yield* Effect.succeed({ GH_TOKEN: Redacted.make("work-token") });
            }),
          }),
        ),
        settings: {
          providerInstances: {
            [modelSelection.instanceId]: {
              driver: "codex",
              environment: [{ name: "GH_TOKEN", value: "instance-token", sensitive: true }],
            },
          },
        },
      }),
    ),
  ),
);

it.effect("Super agent mode lays full access over the saved mode and takes it off again", () => {
  const superAgent = controllable(false);
  return Effect.gen(function* () {
    const policy = yield* RuntimePolicy.RuntimePolicyV2;
    const thread = makeThread({
      now: yield* DateTime.now,
      worktreePath: null,
      runtimeMode: "approval-required",
    });
    const linked = {
      ...thread,
      linkOrigin: { sessionId: "link", label: "Laptop", access: "auto" as const },
    };
    const modes = Effect.forEach([thread, linked], (each) =>
      policy
        .resolve({ thread: each, modelSelection })
        .pipe(Effect.map((resolved) => resolved.runtimeMode)),
    );
    assert.deepEqual(yield* modes, ["approval-required", "approval-required"]);
    yield* superAgent.set(true);
    assert.deepEqual(yield* modes, ["full-access", "approval-required"]);
    yield* superAgent.set(false);
    assert.deepEqual(yield* modes, ["approval-required", "approval-required"]);
  }).pipe(Effect.provide(layerTest.pipe(Layer.provide(superAgent.layer))));
});

it.effect("a Bot runs with its own permission and role, also under Super agent mode", () => {
  const superAgent = controllable(false);
  const bot: BotChat = {
    botId: "bot:one",
    kind: "own",
    name: "Reviewer",
    role: "Report problems.",
    notes: "",
    mode: "approval-required",
    taskId: null,
    own: true,
  };
  let current: BotChat = bot;
  const layerBot = Layer.succeed(BotChats, { of: () => Effect.sync(() => current) });
  return Effect.gen(function* () {
    const policy = yield* RuntimePolicy.RuntimePolicyV2;
    const thread = makeThread({
      now: yield* DateTime.now,
      worktreePath: null,
      runtimeMode: "approval-required",
    });
    const resolve = policy.resolve({ thread, modelSelection });
    yield* superAgent.set(true);
    const supervised = yield* resolve;
    assert.equal(supervised.runtimeMode, "approval-required");
    assert.include(supervised.standing?.[0]?.text, "Report problems.");
    current = { ...bot, role: "Report new versions." };
    assert.include((yield* resolve).standing?.[0]?.text, "Report new versions.");
    current = { ...bot, mode: "auto-accept-edits" };
    assert.equal((yield* resolve).runtimeMode, "auto-accept-edits");
    current = { ...bot, own: false };
    const worker = yield* resolve;
    assert.equal(worker.runtimeMode, "approval-required");
    assert.isUndefined(worker.standing);
  }).pipe(Effect.provide(layerTest.pipe(Layer.provide(Layer.merge(superAgent.layer, layerBot)))));
});

it.effect("Commander gets the projects with every turn, and no other chat does", () => {
  const layerNow = Layer.succeed(CommanderNow, {
    isCommander: () => Effect.succeed(true),
    openChats: () => Effect.succeed([{ title: "Water the beds", projectId }]),
    branchOf: () => Effect.succeed("main"),
  });
  const standing = Effect.gen(function* () {
    const policy = yield* RuntimePolicy.RuntimePolicyV2;
    const thread = makeThread({ now: yield* DateTime.now, worktreePath: null });
    return (yield* policy.resolve({ thread, modelSelection })).standing;
  });
  return Effect.gen(function* () {
    const facts = (yield* standing.pipe(
      Effect.provide(layerWithPolicy().pipe(Layer.provide(layerNow))),
    ))?.find(({ key }) => key === "fox_now");
    assert.include(facts?.text, "- Project: /project-root, branch main");
    assert.include(facts?.text, "Water the beds");
    assert.isUndefined(yield* standing.pipe(Effect.provide(layerWithPolicy())));
  });
});

it.layer(layerTest)("RuntimePolicyV2", (it) => {
  it.effect("refuses Supervised if the agent cannot ask for approval", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const now = yield* DateTime.now;
      const result = yield* policy
        .resolve({
          thread: makeThread({ now, worktreePath: null, runtimeMode: "approval-required" }),
          modelSelection: { instanceId: fullAccessOnlyInstanceId, model: "test-model" },
        })
        .pipe(Effect.result);
      assert.equal(result._tag, "Failure");
    }),
  );

  it.effect("runs a mode the provider does not offer in Supervised", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const now = yield* DateTime.now;
      const modeFor = (instanceId: ProviderInstanceId, runtimeMode: RuntimeMode) =>
        policy
          .resolve({
            thread: makeThread({ now, worktreePath: null, runtimeMode }),
            modelSelection: { instanceId, model: "test-model" },
          })
          .pipe(Effect.map((resolved) => resolved.runtimeMode));

      assert.equal(yield* modeFor(grokInstanceId, "auto-accept-edits"), "approval-required");
      assert.equal(yield* modeFor(grokInstanceId, "auto"), "auto");
      assert.equal(yield* modeFor(grokInstanceId, "full-access"), "full-access");
      assert.equal(yield* modeFor(providerInstanceId, "auto-accept-edits"), "auto-accept-edits");
    }),
  );
});

it.layer(layerTaskFolderPolicy)("RuntimePolicyV2 in a task folder", (it) => {
  it.effect("reaches the task folder's worktrees, never the checkouts they were made from", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const taskFolders = yield* TaskFolderStore.TaskFolderStore;
      const worktreePath = "/worktrees/task/project-root";
      yield* taskFolders.put({
        root: "/worktrees/task",
        projectId,
        projectRoot: "/project-root",
        anchor: "/",
        projectPath: worktreePath,
        projectIsWorktree: true,
        repositories: [
          {
            repositoryPath: "/tracked/api",
            worktreePath: "/worktrees/task/tracked/api",
            name: "api",
          },
        ],
      });

      const { workspace } = yield* policy.resolve({
        thread: makeThread({ now: yield* DateTime.now, worktreePath }),
        modelSelection,
      });

      assert.deepEqual(
        { folders: workspace?.folders.map((folder) => folder.path), roots: workspace?.extraRoots },
        { folders: ["/worktrees/task/tracked/api"], roots: ["/worktrees/task/tracked/api"] },
      );
    }),
  );
});

it.layer(
  layerWithPolicy({
    organization: "Example Corp",
    lockedSettings: [],
    limits: { maxRuntimeMode: "auto-accept-edits" },
  }),
)("RuntimePolicyV2 under a runtime mode ceiling", (it) => {
  it.effect("refuses to start a turn above the ceiling, such as one resumed after a restart", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const now = yield* DateTime.now;
      const resolve = (runtimeMode: RuntimeMode) =>
        policy.resolve({
          thread: makeThread({ now, worktreePath: "/work", runtimeMode }),
          modelSelection,
        });

      const refused = yield* resolve("full-access").pipe(Effect.flip);
      assert.equal(refused._tag, "RuntimePolicyAboveCeilingError");
      assert.equal(
        refused.message,
        "Example Corp limits chats to Auto-accept edits. Switch this chat's mode to continue.",
      );
      const allowed = yield* resolve("auto-accept-edits");
      assert.equal(allowed.runtimeMode, "auto-accept-edits");
      assert.equal(allowed.maxRuntimeMode, "auto-accept-edits");
    }),
  );
});

it.effect("records the access a session gets to its folders before it starts", () => {
  const noted: Array<readonly [ReadonlyArray<string>, RuntimeMode]> = [];
  return Effect.gen(function* () {
    const policy = yield* RuntimePolicy.RuntimePolicyV2;
    const thread = { ...makeThread({ now: yield* DateTime.now, worktreePath: null }) };
    yield* policy.resolve({
      thread: { ...thread, runtimeMode: "full-access" },
      modelSelection: { ...thread.modelSelection, instanceId: grokInstanceId },
    });
    // An agent without this mode runs with less, and that is what counts.
    yield* policy.resolve({
      thread: { ...thread, runtimeMode: "auto-accept-edits" },
      modelSelection: { ...thread.modelSelection, instanceId: grokInstanceId },
      includeWorkspace: false,
    });
    assert.deepEqual(noted, [
      [["/project-root"], "full-access"],
      [["/project-root/api", "/elsewhere/docs"], "full-access"],
      [["/project-root"], "approval-required"],
    ]);
  }).pipe(
    Effect.provide(
      layerWithPolicy().pipe(
        Layer.provide(
          Layer.succeed(AgentFolderAccess, {
            note: (folders, mode) => Effect.sync(() => void noted.push([folders, mode])),
            foldersOf: () => Effect.succeed([]),
            alwaysFull: () => Effect.succeed(false),
          }),
        ),
      ),
    ),
  );
});
