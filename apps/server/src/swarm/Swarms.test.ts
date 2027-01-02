import { DecisionEngine } from "../decisionEngine/DecisionEngine.ts";
import type { AgentProgram } from "@t3tools/contracts/agentPrograms";
import { ChatAttachmentId } from "@t3tools/contracts/chatAttachment";
import { ComposerContextId } from "@t3tools/contracts/composerContext";
import { createPendingAttachmentId, resolveAttachmentPath } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as CollisionGuard from "../fox/CollisionGuardService.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { expect, it } from "@effect/vitest";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
} from "@t3tools/contracts/auth";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import {
  AuthSessionId,
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderTurnId,
  RuntimeRequestId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  OrchestrationV2DelegatedFrom,
  OrchestrationV2ProviderCapabilities,
} from "@t3tools/contracts/orchestrationV2";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { CALM_HOST_PRESSURE, type HostPressureLevel } from "@t3tools/contracts/resourceTelemetry";
import type { ServerProvider } from "@t3tools/contracts/server";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { SwarmTask } from "@t3tools/contracts/swarm";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { CollisionClash } from "@t3tools/contracts/collisionGuard";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";

import * as RpcTest from "effect/rpc/RpcTest";
import * as RpcAuthorization from "../auth/RpcAuthorization.ts";
import * as Ws from "../ws.ts";
import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as ServerHttp from "../http.ts";
import * as AssetSigner from "../assets/AssetSigner.ts";
import { ASSET_ROUTE_PREFIX } from "../assets/AssetAccess.ts";
import * as NativeAppIconResolver from "../assets/NativeAppIconResolver.ts";
import * as WorkspacePreviewRevisions from "../assets/WorkspacePreviewRevisions.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import { ClaudeProviderCapabilities } from "../orchestration-v2/Adapters/ClaudeAdapter.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as RpcInstrumentation from "../observability/RpcInstrumentation.ts";
import * as CommandOutputHub from "../orchestration-v2/CommandOutputHub.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ThreadMessageIntake from "../orchestration-v2/ThreadMessageIntake.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { makeCommitsLeftOut } from "../mcp/WorktreeCommits.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import { descriptorOf, linkTo, servePeer } from "../peer/PeerLinks.testkit.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { FoxWorkspace } from "../project/FoxWorkspace.ts";
import { FolderPrograms, FolderProgramsRunningError } from "../orchestration-v2/FolderPrograms.ts";
import * as ResultHome from "../home/ResultHome.ts";
import { exited, layerFoxWorkspace } from "../project/FoxWorkspace.testkit.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as EndedWork from "../pairing/endedWork.ts";
import * as PairedWorkers from "../pairing/PairedWorkers.ts";
import * as PairKeys from "../pairing/PairKeys.ts";
import * as Swarms from "./Swarms.ts";

type McpInvocationScope = McpInvocationContext.McpInvocationScope;

const WATCH: AgentProgram = {
  pid: 7,
  startedAt: "1",
  name: "python3 watch.py",
  command: "python3 watch.py",
  chat: "Shop",
  since: "2026-01-01T00:00:00.000Z",
};

const environmentId = EnvironmentId.make("environment:swarm-test");
const lead = ThreadId.make("thread:lead");
const claude = {
  driver: ProviderDriverKind.make("claudeAgent"),
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-test",
};
const codex = {
  driver: ProviderDriverKind.make("codex"),
  instanceId: ProviderInstanceId.make("codex"),
  model: "codex-test",
};
const provider = (agent: typeof claude): ServerProvider => ({
  instanceId: agent.instanceId,
  driver: agent.driver,
  enabled: true,
  installed: true,
  version: "test",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-06-17T00:00:00.000Z",
  models: [{ slug: agent.model, name: agent.model, isCustom: false, capabilities: null }],
  slashCommands: [],
  skills: [],
});

const codexWithEffort: ServerProvider = {
  ...provider(codex),
  models: ["gpt-5.4-sol", "gpt-6.1-sol", codex.model].map((slug) => ({
    slug,
    name: slug,
    isCustom: false,
    capabilities: {
      optionDescriptors: [
        {
          id: "reasoningEffort",
          label: "Effort",
          type: "select",
          options: [
            { id: "low", label: "Low" },
            { id: "max", label: "Max", isDefault: true },
          ],
        },
      ],
    },
  })),
};

const scopeOf = (threadId: ThreadId): McpInvocationScope => ({
  environmentId,
  requestNamespace: `provider-session:${threadId}`,
  thread: {
    threadId,
    providerSessionId: `provider-session:${threadId}`,
    providerInstanceId: claude.instanceId,
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
});
const read = (task: string, more: Partial<SwarmTask> = {}): SwarmTask => ({
  task,
  title: task,
  shared: true,
  ...more,
});

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  clientCapabilities: {},
  clientInfo: { name: "swarm-test", version: "1.0.0" },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "swarm-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});
const callTool = (scope: McpInvocationScope, args: Record<string, unknown>) =>
  Effect.flatMap(McpServer.McpServer, (server) =>
    server.callTool({ name: "t3_swarm", arguments: args }).pipe(
      Effect.provideService(McpSchema.McpServerClient, client),
      Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
      Effect.map((result) => {
        const [first] = result.content;
        return JSON.parse(first?.type === "text" ? first.text : "null");
      }),
    ),
  );
const personScope = (access: "full-access" | "approval-required"): McpInvocationScope => ({
  environmentId,
  requestNamespace: "client:cli",
  thread: undefined,
  client: { sessionId: "session:cli", label: "cli", access },
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
});

/** Agents that only do what the test says, on a database that outlives one server. */
const makeMachine = Effect.fnUntraced(function* (
  settings: {
    readonly swarmTellClashes?: boolean;
    readonly swarmWorkerLimit?: number;
    readonly swarmDepthLimit?: number;
    readonly acceptRemoteSwarmWorkers?: boolean;
    readonly swarmRunOn?: string;
  } = {},
  providerSnapshots = [provider(claude), provider(codex)],
  descriptor = descriptorOf(environmentId, "Swarm"),
  checkout?: string,
  beforeRaceResolve: Effect.Effect<void> = Effect.void,
  checkoutStarting: (path: string) => boolean = () => false,
  decisionEngine?: DecisionEngine["Service"],
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const cwd = checkout ?? (yield* checkpointWorkspace("swarm"));
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "fox-swarm-" });
  const databaseLayer = SqlitePersistence.layerFromPath(path.join(directory, "state.sqlite")).pipe(
    Layer.provide(NodeServices.layer),
  );
  yield* Effect.provide(Effect.void, databaseLayer);
  const turns: Array<McpToolkitSupport.ScriptedStartedTurn> = [];
  const memory: {
    level: HostPressureLevel;
    cpu: HostPressureLevel;
    reading: Effect.Effect<void>;
  } = {
    level: "none",
    cpu: "none",
    reading: Effect.void,
  };

  const end = Effect.fnUntraced(function* (
    threadId: ThreadId,
    status: "completed" | "interrupted",
    text?: string,
    checkedCheckout?: string,
    checkCommand = "npm test",
  ) {
    const { turn, events } = turns.findLast((entry) => entry.turn.threadId === threadId)!;
    const now = yield* DateTime.now;
    const driver = turn.providerThread.driver;
    const providerTurn = {
      id: `provider-turn:${turn.attemptId}`,
      providerThreadId: turn.providerThread.id,
      nodeId: turn.rootNodeId,
      runAttemptId: turn.attemptId,
      nativeTurnRef: null,
      ordinal: turn.providerTurnOrdinal,
      status,
      startedAt: now,
      completedAt: now,
    } as Extract<
      ProviderAdapter.ProviderAdapterEvent,
      { type: "provider_turn.updated" }
    >["providerTurn"];
    const said = {
      threadId,
      runId: turn.runId,
      nodeId: turn.rootNodeId,
      text: text ?? "",
      streaming: false,
      createdAt: now,
      updatedAt: now,
    };
    const messageId = MessageId.make(`message:said:${turn.attemptId}`);
    const events_: ReadonlyArray<ProviderAdapter.ProviderAdapterEvent> = [
      ...(text === undefined
        ? []
        : [
            {
              type: "message.updated" as const,
              driver,
              message: {
                ...said,
                id: messageId,
                role: "assistant" as const,
                createdBy: "agent" as const,
                creationSource: "provider" as const,
                attachments: [],
              },
            },
            {
              type: "turn_item.updated" as const,
              driver,
              turnItem: {
                ...said,
                id: TurnItemId.make(`item:said:${turn.attemptId}`),
                providerThreadId: turn.providerThread.id,
                providerTurnId: providerTurn.id,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 5,
                status: "completed" as const,
                title: null,
                startedAt: now,
                completedAt: now,
                type: "assistant_message" as const,
                messageId,
              },
            },
          ]),
      ...(checkedCheckout === undefined
        ? []
        : [
            {
              type: "turn_item.updated" as const,
              driver,
              turnItem: {
                id: TurnItemId.make(`item:check:${turn.attemptId}`),
                threadId,
                runId: turn.runId,
                nodeId: turn.rootNodeId,
                providerThreadId: turn.providerThread.id,
                providerTurnId: providerTurn.id,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 4,
                status: "completed" as const,
                title: null,
                startedAt: now,
                completedAt: now,
                updatedAt: now,
                type: "command_execution" as const,
                input: `/bin/zsh -lc "${checkCommand}"`,
                cwd: checkedCheckout,
                exitCode: 0,
              },
            },
          ]),
      { type: "provider_turn.updated", driver, providerTurn },
      {
        type: "turn.terminal",
        driver,
        providerThreadId: turn.providerThread.id,
        providerTurnId: providerTurn.id,
        runOrdinal: turn.runOrdinal,
        status,
        failure: null,
        threadDisposition: "reusable",
      },
    ];
    yield* Effect.forEach(events_, (event) => Queue.offer(events, event), { discard: true });
  });

  const adapter = (agent: typeof claude, capabilities: OrchestrationV2ProviderCapabilities) =>
    McpToolkitSupport.makeScriptedProviderAdapter({
      ...agent,
      cwd,
      capabilities,
      turns,
      onInterrupt: ({ providerThread }) =>
        providerThread.appThreadId === null
          ? Effect.void
          : end(providerThread.appThreadId, "interrupted"),
    });

  const noChecks = Layer.effect(
    FoxWorkspace,
    Effect.map(FoxWorkspace, (fox) => ({
      ...fox,
      resolve: () => beforeRaceResolve.pipe(Effect.as(cwd)),
    })),
  ).pipe(
    Layer.provide(
      layerFoxWorkspace(
        cwd,
        () => Effect.succeed(exited("")),
        () => undefined,
      ),
    ),
  );
  /** Of agents, still running in the checkout. */
  const programs: Array<AgentProgram> = [];
  /** A server on this machine; the next one finds what the last one left. */
  const runtimeLayer = () =>
    Swarms.layer.pipe(
      Layer.provide(decisionEngine ? Layer.succeed(DecisionEngine, decisionEngine) : Layer.empty),
      Layer.provide(
        Layer.effect(
          FileSystem.FileSystem,
          Effect.map(FileSystem.FileSystem, (fs) => ({
            ...fs,
            exists: (path: string) =>
              checkoutStarting(path) ? Effect.succeed(false) : fs.exists(path),
          })),
        ),
      ),
      Layer.provide(noChecks),
      Layer.provide(
        Layer.succeed(FolderPrograms, {
          running: () => Effect.succeed(programs),
          prepare: (_folders, { answer } = {}) =>
            Effect.suspend(() => {
              if (answer) programs.length = 0;
              return programs.length === 0
                ? Effect.void
                : Effect.fail(new FolderProgramsRunningError({ programs: [...programs] }));
            }),
        }),
      ),
      Layer.provide(FetchHttpClient.layer),
      Layer.provideMerge(ResultHome.layer),
      Layer.provideMerge(DocumentText.layer),
      Layer.provide(
        Layer.succeed(HostResources.HostResources, {
          read: Effect.succeed({
            sampledAt: 0,
            cpuUtilization: null,
            cpuCount: 8,
            availableMemoryBytes: 16 * 1024 ** 3,
            totalMemoryBytes: 32 * 1024 ** 3,
          }),
          pressure: Stream.empty,
          readPressure: Effect.suspend(() => memory.reading).pipe(
            Effect.andThen(
              Effect.sync(() => ({
                ...CALM_HOST_PRESSURE,
                memory: memory.level,
                cpu: memory.cpu,
              })),
            ),
          ),
        }),
      ),
      Layer.provideMerge(
        McpToolkitSupport.makeMcpTestBaseLayer({
          prefix: "fox-swarm-",
          name: "swarm",
          databaseLayer,
          adapterRegistry: ProviderAdapterRegistry.layerFromAdapters([
            adapter(claude, ClaudeProviderCapabilities),
            adapter(codex, CodexProviderCapabilities),
          ]),
          providerRegistry: ProviderRegistryMock.layer(providerSnapshots),
          recoverOnStartup: true,
          settings,
          environmentDescriptor: descriptor,
        }),
      ),
      Layer.fresh,
    );

  const serverLayer = () =>
    McpHttpServer.layerSwarmToolkit.pipe(
      Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
      Layer.provideMerge(AssetSigner.layer.pipe(Layer.provideMerge(runtimeLayer()))),
    );
  const sql = <A, E>(run: (client: SqlClient.SqlClient) => Effect.Effect<A, E>) =>
    Effect.flatMap(SqlClient.SqlClient, run).pipe(Effect.provide(databaseLayer));
  return { cwd, turns, programs, memory, sql, end, serverLayer, runtimeLayer };
});
type Machine = Effect.Success<ReturnType<typeof makeMachine>>;

/** Looks again after each event of the server or its groups. */
const eventually = <A, E, R>(look: Effect.Effect<A, E, R>, ready: (value: A) => boolean) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sink = yield* EventSink.EventSinkV2;
    const changes = yield* (yield* Swarms.Swarms).subscribeChanges();
    const events = orchestrator.streamDomainEventsFrom(yield* sink.latestSequence());
    const first = yield* look;
    if (ready(first)) return first;
    const later = yield* Stream.merge(changes, events).pipe(
      Stream.mapEffect(() => look),
      Stream.filter(ready),
      Stream.runHead,
      Effect.timeoutOption("20 seconds"),
    );
    if (Option.isSome(later) && Option.isSome(later.value)) return later.value.value;
    return expect.fail(`Never became true. Last value: ${JSON.stringify(yield* look)}`);
  }).pipe(Effect.scoped);

const say = (threadId: ThreadId, text: string) =>
  Effect.flatMap(Orchestrator.OrchestratorV2, (orchestrator) =>
    orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`say:${threadId}:${text}`),
      threadId,
      messageId: MessageId.make(`message:${threadId}:${text}`),
      text,
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    }),
  );

const working = (machine: Machine, threadId: ThreadId, times = 1) =>
  eventually(
    Effect.sync(() => machine.turns.filter((entry) => entry.turn.threadId === threadId).length),
    (count) => count >= times,
  );

const createLead = (
  machine: Machine,
  runtimeMode: RuntimeMode = "full-access",
  delegatedFrom?: OrchestrationV2DelegatedFrom,
  threadId = lead,
  worktreePath: string | null = machine.cwd,
) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${threadId}`),
      threadId,
      projectId: ProjectId.make("project:swarm"),
      title: "Lead",
      modelSelection: { instanceId: claude.instanceId, model: claude.model },
      runtimeMode,
      ...(delegatedFrom === undefined
        ? {}
        : {
            delegatedFrom,
            linkOrigin: {
              sessionId: "session:original-lead",
              label: "Original computer",
              access: "full-access" as const,
            },
          }),
      interactionMode: "default",
      branch: null,
      worktreePath,
      createdBy: "user",
      creationSource: "web",
    });
  });

const openLead = (
  machine: Machine,
  runtimeMode: RuntimeMode = "full-access",
  delegatedFrom?: OrchestrationV2DelegatedFrom,
  threadId = lead,
  worktreePath: string | null = machine.cwd,
) =>
  Effect.gen(function* () {
    yield* createLead(machine, runtimeMode, delegatedFrom, threadId, worktreePath);
    yield* say(threadId, "Lead a group");
    yield* working(machine, threadId);
  });

const swarms = Swarms.Swarms;
const groupOf = (threadId: ThreadId) =>
  Effect.flatMap(swarms, (service) => service.list(scopeOf(threadId))).pipe(
    Effect.map(({ swarms: [swarm] }) => swarm!),
  );
const statesOf = (threadId: ThreadId) =>
  Effect.map(groupOf(threadId), (swarm) => swarm.workers.map((worker) => worker.state).join(" "));

const everything = Effect.all([
  Swarms.Swarms,
  Orchestrator.OrchestratorV2,
  EventSink.EventSinkV2,
  ProjectService.ProjectService,
  McpServer.McpServer,
  CommandOutputHub.CommandOutputHub,
  GitVcsDriver.GitVcsDriver,
  FileSystem.FileSystem,
  Path.Path,
  ServerConfig.ServerConfig,
]);
const onMachine = <E, R>(
  test: (machine: Machine) => Effect.Effect<void, E, Effect.Services<typeof everything> | R>,
  settings?: Parameters<typeof makeMachine>[0],
  providerSnapshots?: ReadonlyArray<ServerProvider>,
  guard?: CollisionGuard.CollisionGuardService["Service"],
  beforeRaceResolve?: Effect.Effect<void>,
  checkoutStarting?: (path: string) => boolean,
  decisionEngine?: DecisionEngine["Service"],
) =>
  Effect.gen(function* () {
    const machine = yield* makeMachine(
      settings,
      providerSnapshots === undefined ? undefined : [...providerSnapshots],
      undefined,
      undefined,
      beforeRaceResolve,
      checkoutStarting,
      decisionEngine,
    );
    const server = machine.serverLayer();
    yield* test(machine).pipe(
      Effect.provide(
        guard === undefined
          ? server
          : server.pipe(Layer.provide(Layer.succeed(CollisionGuard.CollisionGuardService, guard))),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.live("different agents work in one group and their results come back once", () =>
  onMachine((machine) =>
    Effect.gen(function* () {
      yield* openLead(machine);
      const service = yield* swarms;
      const started = yield* service.start(scopeOf(lead), {
        leadThreadId: lead,
        tasks: [read("Review"), read("Test", { provider: "codex", model: codex.model })],
      });
      expect(started.workers.map(({ state, provider: agent }) => [state, agent])).toEqual([
        ["working", "claudeAgent"],
        ["working", "codex"],
      ]);
      const [review, test] = started.workers;
      yield* working(machine, review!.threadId!);
      yield* working(machine, test!.threadId!);

      const waiting = yield* Effect.forkChild(service.wait(scopeOf(lead), { until: "any" }));
      yield* machine.end(test!.threadId!, "completed", "All tests pass.");
      const first = yield* Fiber.join(waiting);
      expect(first.results).toEqual([
        { workerId: test!.workerId, text: "All tests pass.", cut: false },
      ]);
      expect(first.swarm.counts).toMatchObject({ working: 1, done: 1 });

      const rest = yield* Effect.forkChild(service.wait(scopeOf(lead), { until: "any" }));
      yield* machine.end(review!.threadId!, "completed", "Two findings.");
      expect((yield* Fiber.join(rest)).results).toEqual([
        { workerId: review!.workerId, text: "Two findings.", cut: false },
      ]);
    }),
  ),
);

const codexWithSol = {
  ...provider(codex),
  models: ["gpt-6.2-sol", "gpt-6.10-sol", "gpt-6.11-sol-fast"].map((slug) => ({
    slug,
    name: slug,
    isCustom: false,
    capabilities: null,
  })),
} satisfies ServerProvider;
const codexSpent = {
  ...codexWithSol,
  usageLimits: {
    checkedAt: "2026-06-17T00:00:00.000Z",
    windows: [{ id: "five_hour", kind: "session", label: "Session", usedPercent: 100 }],
  },
} satisfies ServerProvider;

it.live.each([
  ["ready", [codexWithSol], { provider: "codex", model: "gpt-6.10-sol" }],
  ["spent", [codexSpent], { provider: "claudeAgent", model: claude.model }],
  ["missing", [], { provider: "claudeAgent", model: claude.model }],
] as const)(
  "automatic workers pick a ready model with usage when Codex is %s",
  ([_scenario, inventory, expected]) =>
    onMachine(
      (machine) =>
        Effect.gen(function* () {
          yield* openLead(machine);
          const { workers } = yield* (yield* swarms).start(scopeOf(lead), {
            leadThreadId: lead,
            tasks: [
              read("Automatic", { provider: "any" }),
              read("Named", { provider: "claudeAgent" }),
            ],
          });
          expect(workers[0]).toMatchObject({ state: "working", ...expected });
          expect(workers[1]).toMatchObject({
            state: "working",
            provider: "claudeAgent",
            model: claude.model,
          });
        }),
      {},
      [provider(claude), ...inventory],
    ),
);
it.live("tasks over the limit wait, and start in order after the lead's turn is over", () =>
  onMachine(
    (machine) =>
      Effect.gen(function* () {
        yield* openLead(machine);
        const service = yield* swarms;
        const started = yield* service.start(scopeOf(lead), {
          leadThreadId: lead,
          tasks: [read("One"), read("Two"), read("Three")],
        });
        expect(started.workers.map(({ state }) => state)).toEqual(["working", "queued", "queued"]);
        expect(started.waitingFor).toBe("limit");
        yield* working(machine, started.workers[0]!.threadId!);
        yield* machine.end(lead, "completed", "I wait for them.");
        yield* machine.end(started.workers[0]!.threadId!, "completed", "One is done.");
        const next = yield* eventually(
          groupOf(lead),
          ({ counts }) => counts.done === 1 && counts.working === 1,
        );
        expect(next.workers.map(({ state }) => state)).toEqual(["done", "working", "queued"]);
        // The first result is claimed for a wake of the lead, as any delegated task's is.
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        yield* eventually(
          orchestrator.getThreadProjection(lead),
          ({ subagents }) => subagents[0]?.completionDelivery?.state === "claimed",
        );
      }),
    { swarmWorkerLimit: 1 },
  ),
);

it.live(
  "a queued worker's follow-up is part of its task, and it takes no answer before it starts",
  () =>
    onMachine(
      (machine) =>
        Effect.gen(function* () {
          yield* openLead(machine);
          const service = yield* swarms;
          const { workers } = yield* service.start(scopeOf(lead), {
            leadThreadId: lead,
            tasks: [read("One"), read("Two")],
          });
          yield* service.send(scopeOf(lead), {
            workerId: workers[1]!.workerId,
            message: "Also check the docs.",
          });
          yield* working(machine, workers[0]!.threadId!);
          yield* machine.end(workers[0]!.threadId!, "completed");
          const { workers: later } = yield* eventually(
            groupOf(lead),
            (swarm) => swarm.workers[1]!.threadId !== null,
          );
          yield* working(machine, later[1]!.threadId!);
          const turn = machine.turns.find((entry) => entry.turn.threadId === later[1]!.threadId)!;
          expect(turn.turn.message.text).toContain("Two\n\nAlso check the docs.");
        }),
      { swarmWorkerLimit: 1 },
    ),
);

it.live("a worker is not told that the user asked when a scheduled task started its lead", () =>
  onMachine((machine) =>
    Effect.gen(function* () {
      yield* createLead(machine);
      yield* (yield* Orchestrator.OrchestratorV2).dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("scheduled-lead"),
        threadId: lead,
        messageId: MessageId.make("message:scheduled-lead"),
        text: "Lead a group",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        scheduledTaskId: ScheduledTaskId.make("nightly"),
        createdBy: "user",
        creationSource: "web",
      });
      yield* working(machine, lead);
      const { workers } = yield* (yield* swarms).start(scopeOf(lead), {
        leadThreadId: lead,
        tasks: [read("First")],
      });
      const worker = workers[0]!.threadId!;
      yield* working(machine, worker);
      const textOf = (threadId: ThreadId) =>
        machine.turns.find(({ turn }) => turn.threadId === threadId)?.turn.message.text;
      expect(textOf(worker)).toContain("sent this message, not the user.]");

      const own = yield* (yield* swarms).start(personScope("full-access"), {
        leadThreadId: lead,
        tasks: [read("Second")],
        startedByUser: true,
      });
      const asked = own.workers[0]!.threadId!;
      yield* working(machine, asked);
      expect(textOf(asked)).toContain("started from the user's own request");
    }),
  ),
);

it.live.each(["start_immediately", "restart_active"] as const)(
  "a worker that changes provider with %s still reads that the user started its task",
  (mode) =>
    onMachine((machine) =>
      Effect.gen(function* () {
        yield* openLead(machine);
        const { workers } = yield* (yield* swarms).start(scopeOf(lead), {
          leadThreadId: lead,
          tasks: [read("First")],
        });
        const worker = workers[0]!.threadId!;
        yield* working(machine, worker);
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const { runs } = yield* orchestrator.getThreadProjection(worker);
        if (mode === "start_immediately") {
          yield* machine.end(worker, "completed", "Half done.");
          yield* eventually(
            orchestrator.getThreadProjection(worker),
            ({ runs }) => runs[0]?.status === "completed",
          );
        }
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("switch-worker"),
          threadId: worker,
          messageId: MessageId.make("message:switch-worker"),
          text: "Go on with this model.",
          attachments: [],
          modelSelection: { instanceId: codex.instanceId, model: codex.model },
          dispatchMode:
            mode === "restart_active" ? { type: mode, targetRunId: runs[0]!.id } : { type: mode },
          createdBy: "user",
          creationSource: "web",
        });
        const { contextHandoffs } = yield* eventually(
          orchestrator.getThreadProjection(worker),
          ({ contextHandoffs }) => contextHandoffs.length > 0,
        );
        expect(contextHandoffs.map(({ summaryText }) => summaryText)).toEqual([
          expect.stringContaining("the user's own request in the lead chat"),
        ]);
      }),
    ),
);

it.live("a group message reaches running and queued workers and skips stopped workers", () =>
  onMachine(
    (machine) =>
      Effect.gen(function* () {
        yield* openLead(machine);
        const service = yield* swarms;
        const { swarmId, workers } = yield* service.start(scopeOf(lead), {
          leadThreadId: lead,
          tasks: [read("First"), read("Second"), read("Third")],
        });
        yield* service.stop(scopeOf(lead), { workerId: workers[2]!.workerId });
        const first = workers[0]!.threadId!;
        yield* working(machine, first);
        const message = "Also read the setup guide.";
        const sent = yield* callTool(scopeOf(lead), { action: "send", group: swarmId, message });
        expect(sent).toMatchObject({
          workers: [{ worker: workers[0]!.workerId }, { worker: workers[1]!.workerId }],
        });

        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const projection = yield* orchestrator.getThreadProjection(first);
        expect(projection.runs.some(({ status }) => status === "queued")).toBe(true);
        expect(projection.messages.some(({ text }) => text === message)).toBe(true);

        yield* machine.end(first, "completed");
        yield* working(machine, first, 2);
        const received = machine.turns.filter(({ turn }) => turn.threadId === first);
        expect(received.map(({ turn }) => turn.message.text)).toEqual([
          expect.stringContaining("the user's own request in the lead chat"),
          expect.stringContaining("the user's own request in the lead chat"),
        ]);
        yield* machine.end(first, "completed");
        const later = yield* eventually(
          groupOf(lead),
          ({ workers }) => workers[1]?.threadId != null,
        );
        const second = later.workers[1]!.threadId!;
        yield* working(machine, second);
        expect(
          machine.turns.find(({ turn }) => turn.threadId === second)?.turn.message.text,
        ).toContain(`Second\n\n${message}`);
        expect(later.workers[2]?.state).toBe("stopped");
      }),
    { swarmWorkerLimit: 1 },
  ),
);

it.live("stopping the lead stops its workers and drops the waiting ones", () =>
  onMachine(
    (machine) =>
      Effect.gen(function* () {
        yield* openLead(machine);
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const service = yield* swarms;
        const { workers } = yield* service.start(scopeOf(lead), {
          leadThreadId: lead,
          tasks: [read("One"), read("Two")],
        });
        yield* working(machine, workers[0]!.threadId!);
        yield* orchestrator.dispatch({
          type: "thread.stop",
          commandId: CommandId.make("stop-lead"),
          threadId: lead,
        });
        yield* eventually(statesOf(lead), (states) => states === "stopped stopped");
        expect(machine.turns.filter((entry) => entry.turn.threadId !== lead)).toHaveLength(1);
      }),
    { swarmWorkerLimit: 1 },
  ),
);

it.live("a paired computer keeps the lead's effort on the nearest model it has", () =>
  onMachine(
    () =>
      Effect.gen(function* () {
        const pick = Effect.fnUntraced(function* (
          model: string,
          driverKind: ProviderDriverKind,
          target?: { readonly model: string },
        ) {
          const service = yield* swarms;
          return yield* service.selectPeerWorker(ProjectId.make("project:swarm"), target, {
            driverKind,
            model,
            effort: "low",
          });
        });
        const low = {
          providerInstanceId: codex.instanceId,
          model: "gpt-6.1-sol",
          options: [{ id: "reasoningEffort", value: "low" }],
        };
        expect(yield* pick("gpt-6.2-sol", codex.driver)).toEqual(low);
        expect(yield* pick("codex-test", codex.driver, { model: "gpt-6.2-sol" })).toEqual(low);
        expect(yield* pick(claude.model, claude.driver)).toEqual({
          providerInstanceId: codex.instanceId,
          model: "gpt-6.1-sol",
        });
      }),
    {},
    [provider(claude), codexWithEffort],
  ),
);

it.live.each(["Box", "any", "no machine named, but paired"] as const)(
  "a paired machine runs the worker from the lead commit within the lead's mode (%s)",
  (choice) =>
    onMachine((machine) =>
      Effect.gen(function* () {
        const paired = choice !== "Box" && choice !== "any";
        const machineChoice = paired ? "any" : choice;
        const named = paired ? {} : { machine: choice };
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const git = yield* GitVcsDriver.GitVcsDriver;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-swarm-peer-" });
        const clone = path.join(home, "checkout");
        for (const [cwd, args] of [
          [home, ["clone", "--local", "--", machine.cwd, clone]],
          [clone, ["remote", "set-url", "origin", "https://example.invalid/team/swarm.git"]],
          [machine.cwd, ["remote", "add", "origin", "https://example.invalid/team/swarm.git"]],
        ] as const) {
          yield* git.execute({ operation: "test.swarm.peer.clone", cwd, args });
        }
        if (machineChoice === "any") {
          yield* fs.writeFileString(path.join(machine.cwd, "README.md"), "Unpushed lead commit.\n");
          yield* git.execute({
            operation: "test.swarm.peer.commit",
            cwd: machine.cwd,
            args: ["commit", "-am", "Prepare worker inputs"],
          });
          yield* fs.writeFileString(path.join(machine.cwd, "draft.txt"), "Untracked lead notes.\n");
        }
        const localNested = path.join(machine.cwd, "nested");
        const boxNested = path.join(clone, "different-folder");
        if (machineChoice === "Box") {
          yield* fs.makeDirectory(localNested);
          for (const [cwd, args] of [
            [localNested, ["init", "-b", "main"]],
            [
              localNested,
              [
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.com",
                "commit",
                "--allow-empty",
                "-m",
                "Start nested repository",
              ],
            ],
            [clone, ["clone", "--local", "--", localNested, boxNested]],
            [localNested, ["remote", "add", "origin", "https://example.invalid/team/nested.git"]],
            [boxNested, ["remote", "set-url", "origin", "https://example.invalid/team/nested.git"]],
          ] as const) {
            yield* git.execute({ operation: "test.swarm.nested", cwd, args });
          }
        }
        const descriptor = {
          ...descriptorOf("swarm-box", "Box"),
          platform: { os: "darwin", arch: "arm64" } as const,
        };
        const box = yield* makeMachine(
          { swarmWorkerLimit: 1, acceptRemoteSwarmWorkers: !paired },
          [provider(claude), codexWithEffort],
          descriptor,
          clone,
        );
        const boxContext = yield* Layer.build(
          Layer.mergeAll(
            AssetSigner.layer,
            DocumentText.layer,
            NativeAppIconResolver.layer,
            WorkspacePreviewRevisions.layer,
          ).pipe(Layer.provideMerge(box.runtimeLayer())),
        );
        const boxRuntime = Layer.succeedContext(boxContext);
        const createProject = (root: string) =>
          Effect.flatMap(ProjectService.ProjectService, (projects) =>
            projects.create({
              commandId: CommandId.make("create-project"),
              projectId: ProjectId.make("project:swarm"),
              title: "Swarm",
              workspaceRoot: root,
            }),
          );
        yield* createProject(machine.cwd);
        yield* createProject(clone).pipe(Effect.provide(boxRuntime));
        const busyAttempts = yield* Ref.make(machineChoice === "any" ? 2 : 0);
        const admission = Swarms.Swarms.pipe(
          Effect.map((service) => ({
            ...service,
            acceptPeer: ((...args) =>
              Ref.getAndUpdate(busyAttempts, (left) => Math.max(0, left - 1)).pipe(
                Effect.flatMap((busy) =>
                  busy > 0
                    ? Effect.fail(
                        new OrchestratorMcpFailure({
                          code: "swarm_at_capacity",
                          message: "The receiving computer is busy.",
                        }),
                      )
                    : service.acceptPeer(...args),
                ),
              )) as typeof service.acceptPeer,
          })),
        );
        const launch = McpHttpServer.layerProjectRegistration.pipe(
          Layer.provide(Layer.effect(Swarms.PeerSwarmAdmission, admission)),
        );
        const holdResult = yield* Ref.make(false);
        const exportRequested = yield* Deferred.make<void>();
        const releaseExport = yield* Deferred.make<void>();
        yield* Effect.addFinalizer(() => Deferred.succeed(releaseExport, undefined));
        const holdBundleDownload = HttpRouter.middleware(
          (handler) =>
            Effect.gen(function* () {
              const request = yield* HttpServerRequest.HttpServerRequest;
              if (
                request.url.startsWith(`${ASSET_ROUTE_PREFIX}/`) &&
                (yield* Ref.get(holdResult))
              ) {
                yield* Deferred.succeed(exportRequested, undefined);
                yield* Deferred.await(releaseExport);
              }
              return yield* handler;
            }),
          { global: true },
        );
        const peer = yield* servePeer(
          descriptor,
          Layer.mergeAll(
            launch,
            McpHttpServer.layerOrchestratorWithSwarmAdmission,
            McpHttpServer.layerThreadToolkit,
            McpHttpServer.layerSwarmToolkit,
            McpHttpServer.layerAttachmentToolkit,
          ).pipe(Layer.provide(boxRuntime)),
          Layer.mergeAll(ServerHttp.layerAttachmentUploadRoute, ServerHttp.layerAssetRoute).pipe(
            Layer.provide(boxRuntime),
            Layer.provide(holdBundleDownload),
          ),
        ).pipe(Effect.provide(boxRuntime));
        yield* peer.settings.updateSettings({ acceptRemoteSwarmWorkers: !paired });
        yield* linkTo(yield* PeerLinks.PeerLinks, peer, "full-access");
        if (paired) {
          const knows = (id: EnvironmentId, sessionId: AuthSessionId | null, sendsWork: boolean) =>
            Effect.flatMap(PairKeys.PairKeys, (keys) =>
              keys.save(
                {
                  environmentId: id,
                  label: "Other",
                  os: "linux",
                  version: "1",
                  fingerprint: id,
                  keyHash: id,
                  sessionId,
                  theirSession: null,
                  sendsWork,
                  answersWork: true,
                  pairedAs: "Other",
                  addresses: [],
                  access: "workers",
                  theirAccess: "workers",
                  pairedAt: DateTime.makeUnsafe(0),
                  lastSeenAt: null,
                },
                new Uint8Array(32),
              ),
            ).pipe(Effect.provide(PairKeys.layer));
          yield* knows(descriptor.environmentId, null, false);
          const [session] = yield* peer.linkedSessions;
          yield* knows(environmentId, session!.sessionId, false).pipe(Effect.provide(boxRuntime));
        }

        yield* openLead(
          machine,
          "approval-required",
          machineChoice === "any"
            ? {
                environmentId: EnvironmentId.make("another-computer"),
                threadId: ThreadId.make("thread:original-lead"),
                title: "Original lead",
                swarmWorker: true,
              }
            : undefined,
        );
        const service = yield* swarms;
        if (paired) {
          // The other computer lets this one work there. That alone must not bring it work.
          const refused = yield* service
            .start(scopeOf(lead), {
              leadThreadId: lead,
              tasks: [{ task: "Run tests.", machine: "Box" }],
            })
            .pipe(Effect.flip);
          expect(refused.message).toContain("sends no work to");
          const pairs = yield* PairKeys.PairKeys.pipe(Effect.provide(PairKeys.layer));
          yield* pairs.setSendsWork(descriptor.environmentId, true);
          // A list that cannot be read must not open what the person may have closed.
          const sql = yield* SqlClient.SqlClient;
          yield* sql`ALTER TABLE paired_computers RENAME TO lost`;
          const unread = yield* service
            .start(scopeOf(lead), {
              leadThreadId: lead,
              tasks: [{ task: "Run tests.", machine: "Box" }],
            })
            .pipe(Effect.flip);
          expect(unread.message).toContain("sends no work to");
          yield* sql`ALTER TABLE lost RENAME TO paired_computers`;
        }
        const started = yield* service.start(scopeOf(lead), {
          leadThreadId: lead,
          tasks: [
            {
              task: "Run tests.",
              ...named,
              system: "darwin",
              provider: "codex",
              model: machineChoice === "Box" ? "gpt-6.2-sol" : codex.model,
            },
            { task: "Review tests.", ...named, system: "darwin" },
          ],
        });
        if (machineChoice === "any") {
          expect(started.workers[0]).toMatchObject({
            state: "queued",
            environmentId: descriptor.environmentId,
          });
        }
        const { workers } = yield* eventually(
          groupOf(lead),
          ({ workers }) => workers[0]?.threadId != null && workers[1]?.state === "queued",
        );
        const first = workers[0]!.threadId!;
        const getRemoteThread = Effect.flatMap(Orchestrator.OrchestratorV2, (service) =>
          service.getThreadShell(first),
        ).pipe(Effect.provide(boxRuntime));
        yield* working(box, first).pipe(Effect.provide(boxRuntime));
        const remoteThread = yield* getRemoteThread;
        expect(
          workers.map(({ state }) => state),
          JSON.stringify({
            reasons: workers.map(({ reason }) => reason),
            workerThread: first,
            taskId: workers[0]!.taskId,
            remoteMode: remoteThread?.runtimeMode,
            remoteLink: remoteThread?.linkOrigin !== undefined,
            remoteStatus: remoteThread?.status,
            remoteRun: remoteThread?.activeRunId !== null,
          }),
        ).toEqual(["working", "queued"]);
        expect(workers[0]?.environmentId).toBe(descriptor.environmentId);
        if (machineChoice === "any") {
          const child = yield* Effect.flatMap(swarms, (service) =>
            service.start(scopeOf(first), {
              leadThreadId: first,
              tasks: [read("One level too far.")],
            }),
          ).pipe(Effect.provide(boxRuntime), Effect.result);
          expect(child).toMatchObject({
            _tag: "Failure",
            failure: { code: "invalid_request", message: expect.stringContaining("depth 2") },
          });
        }
        expect(remoteThread).toMatchObject({
          runtimeMode: "approval-required",
          providerInstanceId: codex.instanceId,
        });
        const worktree = remoteThread?.worktreePath;
        if (worktree == null) throw new Error("The paired worker did not get a worktree.");
        const leadBase = yield* git.resolveCommit({ cwd: machine.cwd, revision: "HEAD" });
        expect(yield* git.resolveCommit({ cwd: worktree, revision: "HEAD" })).toEqual(leadBase);
        expect(yield* fs.exists(path.join(worktree, "draft.txt"))).toBe(false);

        yield* fs.writeFileString(
          path.join(worktree, "peer-result.txt"),
          "Result committed on the paired machine.\n",
        );
        yield* git.execute({
          operation: "test.swarm.peer.add",
          cwd: worktree,
          args: ["add", "peer-result.txt"],
        });
        yield* git.execute({
          operation: "test.swarm.peer.result",
          cwd: worktree,
          args: [
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.com",
            "commit",
            "-m",
            "Record worker result",
          ],
        });
        let nestedTip: string | null = null;
        if (machineChoice === "Box") {
          const cwd = path.join(worktree, "different-folder");
          yield* fs.writeFileString(path.join(cwd, "nested-result.txt"), "Nested worker result.\n");
          yield* git.execute({
            operation: "test.swarm.nested.add",
            cwd,
            args: ["add", "nested-result.txt"],
          });
          yield* git.execute({
            operation: "test.swarm.nested.commit",
            cwd,
            args: [
              "-c",
              "user.name=Test",
              "-c",
              "user.email=test@example.com",
              "commit",
              "-m",
              "Record nested result",
            ],
          });
          nestedTip = (yield* git.resolveCommit({ cwd, revision: "HEAD" })).commitSha;
        }
        const resultTip = yield* git.resolveCommit({ cwd: worktree, revision: "HEAD" });
        if (machineChoice === "Box") {
          const { turn, events } = box.turns.find((entry) => entry.turn.threadId === first)!;
          const asks = (status: "pending" | "resolved") =>
            Effect.flatMap(DateTime.now, (now) =>
              Queue.offer(events, {
                type: "runtime_request.updated",
                driver: turn.providerThread.driver,
                runtimeRequest: {
                  id: RuntimeRequestId.make("request:commit"),
                  nodeId: turn.rootNodeId,
                  providerTurnId: ProviderTurnId.make(`provider-turn:${turn.attemptId}`),
                  nativeRequestRef: null,
                  kind: "command",
                  status,
                  responseCapability: {
                    type: "live",
                    providerSessionId: turn.providerThread.providerSessionId!,
                  },
                  createdAt: now,
                  resolvedAt: status === "resolved" ? now : null,
                },
              }),
            );
          yield* makeCommitsLeftOut.pipe(
            Effect.flatMap((leftOut) =>
              leftOut.add(first, { hooksNotRun: ["pre-commit"], notSigned: true }),
            ),
            Effect.provide(boxRuntime),
          );
          yield* asks("pending");
          // Any cut call to that computer says this, though it still answers.
          yield* (yield* PeerLinks.PeerLinks).markReachability(descriptor.environmentId, false);
          const waiting = yield* eventually(
            groupOf(lead),
            ({ workers }) => workers[0]?.state === "blocked",
          );
          expect(waiting.workers[0]).toMatchObject({
            pendingRequest: { kind: "command" },
            provider: codex.instanceId,
            model: "gpt-6.1-sol",
            wantedModel: "gpt-6.2-sol",
            hooksNotRun: ["pre-commit"],
            notSigned: true,
          });
          expect(waiting.workers[0]).not.toHaveProperty("disconnected");
          yield* asks("resolved");
          yield* eventually(statesOf(lead), (states) => states.startsWith("working"));
          yield* Ref.set(peer.offline, true);
          yield* service
            .send(scopeOf(lead), {
              workerId: workers[0]!.workerId,
              message: "This cannot be delivered while the link is down.",
            })
            .pipe(Effect.flip);
          const silent = yield* eventually(
            groupOf(lead),
            ({ workers }) => workers[0]?.disconnected === true,
          );
          expect(silent.workers[0]).toMatchObject({ state: "working", model: "gpt-6.1-sol" });
        }
        yield* box.end(first, "completed", "Peer tests pass.");
        yield* Ref.set(peer.offline, false);
        yield* eventually(statesOf(lead), (states) => states === "done working");
        const after = yield* groupOf(lead);
        expect(after.workers[0]?.reason).toBeNull();
        expect((yield* service.read(scopeOf(lead), after.workers[0]!.workerId)).result).toBe(
          "Peer tests pass.",
        );
        const branch = `swarm/${after.workers[0]!.workerId}`;
        yield* eventually(
          git.resolveCommit({ cwd: machine.cwd, revision: branch }).pipe(Effect.option),
          Option.isSome,
        );
        expect(yield* git.resolveCommit({ cwd: machine.cwd, revision: branch })).toEqual(resultTip);
        if (nestedTip !== null) {
          const imported = yield* eventually(
            git.resolveCommit({ cwd: localNested, revision: branch }).pipe(Effect.option),
            Option.isSome,
          );
          expect(Option.getOrNull(imported)?.commitSha).toBe(nestedTip);
        }
        expect(yield* git.resolveCommit({ cwd: machine.cwd, revision: "HEAD" })).toEqual(leadBase);
        expect(box.turns.filter(({ turn }) => turn.threadId === first)).toHaveLength(1);
        const ready = yield* eventually(
          groupOf(lead),
          ({ workers }) => workers[1]?.threadId != null,
        );
        const running = ready.workers[1]!;
        yield* working(box, running.threadId!).pipe(Effect.provide(boxRuntime));
        const resume = yield* Effect.result(
          service.send(scopeOf(lead), {
            workerId: after.workers[0]!.workerId,
            message: "Run another round.",
          }),
        );
        expect(resume).toMatchObject({
          _tag: "Failure",
          failure: { code: "swarm_at_capacity" },
        });
        yield* Ref.set(peer.offline, true);
        const stopping = yield* service.stop(scopeOf(lead), { workerId: running.workerId });
        expect(stopping.workers[0]).toMatchObject({
          state: "working",
          reason: "Stop not confirmed",
        });
        const sendWhileStopping = yield* Effect.flip(
          service.send(scopeOf(lead), {
            workerId: running.workerId,
            message: "This must wait for Stop.",
          }),
        );
        expect(sendWhileStopping.message).toBe("Stop not confirmed");
        yield* Ref.set(peer.offline, false);
        yield* eventually(statesOf(lead), (states) => states === "done stopped");
        expect(
          yield* Effect.flatMap(Orchestrator.OrchestratorV2, (service) =>
            service.getThreadShell(running.threadId!),
          ).pipe(Effect.provide(boxRuntime)),
        ).toMatchObject({ latestRunStopRequested: true });
        if (machineChoice === "Box") {
          yield* eventually(
            Effect.flatMap(Orchestrator.OrchestratorV2, (service) =>
              service.getThreadShell(running.threadId!),
            ).pipe(Effect.provide(boxRuntime)),
            (thread) => thread?.activeRunId === null,
          );
          yield* service.send(scopeOf(lead), {
            workerId: after.workers[0]!.workerId,
            message: "Record the follow-up changes.",
          });
          yield* working(box, first, 2).pipe(Effect.provide(boxRuntime));
          yield* fs.writeFileString(
            path.join(worktree, "peer-result.txt"),
            "Updated worker result.\n",
          );
          expect(yield* fs.exists(worktree)).toBe(true);
          yield* git.execute({
            operation: "test.swarm.peer.followup",
            cwd: worktree,
            args: [
              "-c",
              "user.name=Test",
              "-c",
              "user.email=test@example.com",
              "commit",
              "-m",
              "Update worker result",
              "--",
              "peer-result.txt",
            ],
          });
          const updated = yield* git.resolveCommit({ cwd: worktree, revision: "HEAD" });
          yield* fs.writeFileString(
            path.join(worktree, "different-folder", "draft-result.txt"),
            "Uncommitted edits.\n",
          );
          yield* Ref.set(holdResult, true);
          yield* box.end(first, "completed", "Follow-up done.");
          yield* Deferred.await(exportRequested).pipe(Effect.timeout("20 seconds"));
          const wait = service.wait(scopeOf(lead), { until: "all" });
          const early = yield* wait.pipe(Effect.timeoutOption("250 millis"));
          yield* Deferred.succeed(releaseExport, undefined);
          expect(Option.isNone(early)).toBe(true);
          const waited = yield* wait;
          expect(waited.timedOut).toBe(false);
          expect(waited.swarm.workers[0]?.branch).toBe(branch);
          expect(waited.swarm.workers[0]?.reason).toBe("The worker has uncommitted changes.");
          expect(yield* git.resolveCommit({ cwd: machine.cwd, revision: branch })).toEqual(updated);

          const otherLead = ThreadId.make("thread:another-lead");
          yield* openLead(machine, "approval-required", undefined, otherLead);
          const otherGroup = yield* service.start(scopeOf(otherLead), {
            leadThreadId: otherLead,
            tasks: [{ task: "Occupy the paired slot.", machine: "Box" }],
          });
          const otherWorker = otherGroup.workers[0]!;
          yield* working(box, otherWorker.threadId!).pipe(Effect.provide(boxRuntime));
          const refused = yield* Effect.flip(
            service.send(scopeOf(lead), {
              workerId: after.workers[0]!.workerId,
              message: "This must wait for the other lead's worker.",
            }),
          );
          expect(refused.code).toBe("swarm_at_capacity");
          const receiver = yield* swarms.pipe(Effect.provide(boxRuntime));
          const manualResume = yield* ThreadMessageIntake.dispatchCommand(
            {
              type: "message.dispatch",
              commandId: CommandId.make("resume-worker-from-chat"),
              threadId: first,
              messageId: MessageId.make("message:resume-worker-from-chat"),
              text: "This also needs a free worker slot.",
              attachments: [],
              dispatchMode: { type: "start_immediately" },
              createdBy: "user",
              creationSource: "web",
            },
            { managesProviders: false },
          ).pipe(
            Effect.provideService(Swarms.PeerSwarmAdmission, receiver),
            Effect.provide(boxRuntime),
            Effect.flip,
          );
          expect(manualResume).toMatchObject({ code: "swarm_at_capacity" });
          yield* service.stop(scopeOf(otherLead), { workerId: otherWorker.workerId });
        } else {
          if (paired) {
            yield* service.send(scopeOf(lead), {
              workerId: after.workers[0]!.workerId,
              message: "Run another round.",
            });
            yield* working(box, first, 2).pipe(Effect.provide(boxRuntime));
            // Removing the pair there ends what this computer still runs there.
            const [session] = yield* peer.linkedSessions;
            yield* EndedWork.layer.pipe(
              Layer.provide(
                // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- The ended session is the input; the pair itself has its own tests.
                Layer.mock(PairedWorkers.PairedWorkers)({
                  ended: Stream.make({ sessionId: session!.sessionId, work: "all" }),
                }),
              ),
              Layer.build,
              Effect.provide(boxRuntime),
            );
            yield* eventually(getRemoteThread, (thread) => thread?.activeRunId === null);
          }
          yield* Ref.set(peer.offline, true);
          const queued = yield* service.start(scopeOf(lead), {
            leadThreadId: lead,
            tasks: [{ task: "Use a Mac.", machine: "any", system: "darwin" }],
          });
          expect(queued.workers[0]?.reason?.split("\n")).toEqual([
            "Swarm: Runs linux, but this worker needs darwin.",
            "Box: Could not reach this computer.",
          ]);
        }
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.live("the person's choice of computer beats the agent's, and waits for one that is off", () =>
  onMachine(
    (machine) =>
      Effect.gen(function* () {
        const mini = EnvironmentId.make("mini");
        const pairs = yield* PairKeys.PairKeys.pipe(Effect.provide(PairKeys.layer));
        yield* pairs.save(
          {
            environmentId: mini,
            label: "Mac mini",
            os: "darwin",
            version: "1",
            fingerprint: mini,
            keyHash: mini,
            sessionId: null,
            theirSession: null,
            sendsWork: true,
            answersWork: true,
            pairedAs: "Mac mini",
            addresses: [],
            access: "workers",
            theirAccess: "workers",
            pairedAt: DateTime.makeUnsafe(0),
            lastSeenAt: null,
          },
          new Uint8Array(32),
        );
        const projects = yield* ProjectService.ProjectService;
        yield* projects.create({
          commandId: CommandId.make("create-project"),
          projectId: ProjectId.make("project:swarm"),
          title: "Swarm",
          workspaceRoot: machine.cwd,
        });
        yield* openLead(machine);
        const service = yield* swarms;
        const { swarmId } = yield* service.start(scopeOf(lead), {
          leadThreadId: lead,
          tasks: [{ task: "Read it.", machine: "local" }],
        });
        const shown = yield* service.list(personScope("full-access"), lead);
        expect(shown.computers).toEqual([{ environmentId: mini, label: "Mac mini" }]);
        expect(shown.swarms[0]?.workers[0]).toMatchObject({
          state: "queued",
          reason: "Mac mini: Could not reach this computer.",
          places: [{ environmentId: mini, label: "Mac mini", state: "unreachable" }],
        });
        yield* pairs.setSendsWork(mini, false);
        yield* service.setRunOn(swarmId, null);
        yield* eventually(
          Effect.map(service.list(personScope("full-access"), lead), ({ swarms }) => swarms[0]),
          (group) => group?.workers[0]?.places?.[0]?.state === "closed",
        );
        expect((yield* Effect.flip(service.setRunOn(swarmId, "stranger"))).message).toContain(
          "takes no workers",
        );

        yield* service.setRunOn(swarmId, "local");
        yield* eventually(
          Effect.map(groupOf(lead), ({ workers }) => workers[0]),
          (worker) => worker?.state === "working",
        );
        const [after] = (yield* service.list(personScope("full-access"), lead)).swarms;
        expect(after).toMatchObject({
          runOn: "local",
          workers: [
            {
              environmentId,
              places: [{ environmentId, state: "chosen", used: 0, memoryFree: 16 * 1024 ** 3 }],
            },
          ],
        });
      }),
    { swarmRunOn: "mini" },
  ),
);

it.live("a named machine must be paired before the group can start there", () =>
  onMachine((machine) =>
    Effect.gen(function* () {
      yield* openLead(machine);
      const service = yield* swarms;
      const task = { ...read("Review there"), machine: "Unpaired box" };
      const refused = yield* Effect.flip(
        service.start(scopeOf(lead), { leadThreadId: lead, tasks: [task] }),
      );
      expect(refused.message).toBe('No paired computer named "Unpaired box".');
      expect((yield* service.list(scopeOf(lead))).swarms).toHaveLength(0);
      expect(machine.turns.map(({ turn }) => turn.threadId)).toEqual([lead]);
    }),
  ),
);

it.live("incoming workers share the local worker limit and memory check", () =>
  onMachine(
    (machine) =>
      Effect.gen(function* () {
        yield* openLead(machine);
        const service = yield* swarms;
        const started = yield* service.start(scopeOf(lead), {
          leadThreadId: lead,
          tasks: [read("Use the last place")],
        });
        const { threadId } = started.workers[0]!;
        yield* working(machine, threadId!);
        const accept = service.acceptPeer(Effect.succeed("accepted"));

        expect(yield* Effect.flip(accept)).toMatchObject({ code: "swarm_at_capacity" });
        yield* machine.end(threadId!, "completed");
        yield* eventually(statesOf(lead), (states) => states === "done");

        machine.memory.level = "severe";
        expect(yield* Effect.flip(accept)).toMatchObject({ code: "swarm_at_capacity" });
        machine.memory.level = "none";
        expect(yield* accept).toBe("accepted");
        const late = ThreadId.make("thread:late-peer-launch");
        yield* service.cancelPeer(late, Effect.void);
        expect(
          yield* Effect.flip(service.acceptPeer(Effect.succeed("accepted"), late)),
        ).toMatchObject({
          code: "invalid_request",
          message: "This swarm worker was stopped before it started.",
        });
      }),
    { swarmWorkerLimit: 1 },
  ),
);

it.live("stopping a group leaves another chat's workers alone", () =>
  onMachine((machine) =>
    Effect.gen(function* () {
      yield* openLead(machine);
      const service = yield* swarms;
      const { workers } = yield* service.start(scopeOf(lead), {
        leadThreadId: lead,
        tasks: [read("One"), read("Two")],
      });
      const one = workers[0]!.threadId!;
      yield* working(machine, one);
      yield* working(machine, workers[1]!.threadId!);
      yield* service.stop(scopeOf(lead), { workerId: workers[1]!.workerId });
      yield* eventually(statesOf(lead), (states) => states === "working stopped");

      const stranger = yield* Effect.flip(
        service.stop(scopeOf(ThreadId.make("thread:stranger")), {
          workerId: workers[0]!.workerId,
        }),
      );
      expect(stranger.message).toContain("No worker");
      yield* service.stop(scopeOf(lead), {});
      yield* eventually(statesOf(lead), (states) => states === "stopped stopped");
    }),
  ),
);

it.live("a restarted server keeps the queue and goes on with it", () =>
  Effect.gen(function* () {
    const machine = yield* makeMachine({ swarmWorkerLimit: 1 });
    const before = yield* Effect.gen(function* () {
      yield* openLead(machine);
      const { workers } = yield* (yield* swarms).start(scopeOf(lead), {
        leadThreadId: lead,
        tasks: [read("One"), read("Two")],
      });
      yield* working(machine, workers[0]!.threadId!);
      return yield* groupOf(lead);
    }).pipe(Effect.provide(machine.serverLayer()));

    yield* Effect.gen(function* () {
      const after = yield* groupOf(lead);
      expect(after.swarmId).toBe(before.swarmId);
      expect(after.workers.map(({ workerId }) => workerId)).toEqual(
        before.workers.map(({ workerId }) => workerId),
      );
      const service = yield* swarms;
      yield* service.stop(scopeOf(lead), { workerId: before.workers[0]!.workerId });
      const later = yield* eventually(
        groupOf(lead),
        (swarm) => swarm.workers[1]!.threadId !== null,
      );
      yield* working(machine, later.workers[1]!.threadId!);
      expect(later.workers.map(({ state }) => state)).toEqual(["stopped", "working"]);
    }).pipe(Effect.provide(machine.serverLayer()));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("workers of workers count in the same limit, only as deep as allowed", () =>
  onMachine(
    (machine) =>
      Effect.gen(function* () {
        yield* openLead(machine);
        const service = yield* swarms;
        const { workers } = yield* service.start(scopeOf(lead), {
          leadThreadId: lead,
          tasks: [read("One")],
        });
        const one = workers[0]!.threadId!;
        yield* working(machine, one);
        const below = yield* service.start(scopeOf(one), {
          leadThreadId: one,
          tasks: [read("Below")],
        });
        expect(below.workers.map(({ state, depth }) => [state, depth])).toEqual([["queued", 2]]);

        // A worker that waits for its own worker gives its place up, or neither would go on.
        const waiting = yield* Effect.forkChild(service.wait(scopeOf(one), { until: "all" }));
        const { workers: all } = yield* eventually(
          groupOf(lead),
          (swarm) => swarm.workers[1]?.threadId != null,
        );
        const deep = all[1]!.threadId!;
        yield* working(machine, deep);
        const tooDeep = yield* Effect.flip(
          service.start(scopeOf(deep), { leadThreadId: deep, tasks: [read("Too deep")] }),
        );
        expect(tooDeep.message).toContain("2 deep");
        yield* machine.end(deep, "completed", "Deep result.");
        expect((yield* Fiber.join(waiting)).results.map(({ text }) => text)).toEqual([
          "Deep result.",
        ]);
      }),
    { swarmWorkerLimit: 1 },
  ),
);

it.live("no worker starts while memory is short, and the group says so", () =>
  onMachine((machine) =>
    Effect.gen(function* () {
      yield* openLead(machine);
      machine.memory.level = "severe";
      const started = yield* (yield* swarms).start(scopeOf(lead), {
        leadThreadId: lead,
        tasks: [read("One")],
      });
      expect(started.waitingFor).toBe("memory");
      expect(started.workers[0]!.state).toBe("queued");
    }),
  ),
);

it.live("a busy computer finishes what runs before it starts more workers", () =>
  onMachine((machine) =>
    Effect.gen(function* () {
      yield* openLead(machine);
      machine.memory.cpu = "severe";
      const service = yield* swarms;
      const { workers } = yield* service.start(scopeOf(lead), {
        leadThreadId: lead,
        tasks: [read("One"), read("Two")],
      });
      expect(workers.map(({ state }) => state)).toEqual(["working", "queued"]);
      expect((yield* groupOf(lead)).waitingDetail).toBe("load");
      yield* working(machine, workers[0]!.threadId!);
      yield* machine.end(workers[0]!.threadId!, "completed", "Done.");
      yield* eventually(statesOf(lead), (states) => states === "done working");
    }),
  ),
);

it.live("a waiting group keeps its reason while Fox looks for places again", () =>
  onMachine((machine) =>
    Effect.gen(function* () {
      yield* openLead(machine);
      machine.memory.level = "severe";
      const service = yield* swarms;
      const start = (title: string) =>
        service.start(scopeOf(lead), { leadThreadId: lead, tasks: [read(title)] });
      yield* start("One");
      const looking = yield* Deferred.make<void>();
      const go = yield* Deferred.make<void>();
      machine.memory.reading = Deferred.succeed(looking, undefined).pipe(
        Effect.andThen(Deferred.await(go)),
      );
      const second = yield* Effect.forkChild(start("Two"));
      yield* Deferred.await(looking);
      const meanwhile = yield* groupOf(lead);
      yield* Deferred.succeed(go, undefined);
      expect(meanwhile.waitingFor).toBe("memory");
      expect((yield* Fiber.join(second)).waitingFor).toBe("memory");
    }),
  ),
);

it.live("a worker gets no more permission than its lead has when it starts", () =>
  onMachine((machine) =>
    Effect.gen(function* () {
      yield* openLead(machine, "approval-required");
      const { workers } = yield* (yield* swarms).start(scopeOf(lead), {
        leadThreadId: lead,
        tasks: [read("One")],
      });
      const shell = yield* (yield* Orchestrator.OrchestratorV2).getThreadShell(
        workers[0]!.threadId!,
      );
      expect(shell?.runtimeMode).toBe("approval-required");
    }),
  ),
);

it.live("a question blocks a worker and ends the wait", () =>
  onMachine((machine) =>
    Effect.gen(function* () {
      yield* openLead(machine);
      const service = yield* swarms;
      const { workers } = yield* service.start(scopeOf(lead), {
        leadThreadId: lead,
        tasks: [read("One")],
      });
      const one = workers[0]!.threadId!;
      yield* working(machine, one);
      expect(workers[0]!.machine).toEqual({ label: "Swarm", os: "linux" });
      const waiting = yield* Effect.forkChild(service.wait(scopeOf(lead), { until: "all" }));
      const { turn, events } = machine.turns.find((entry) => entry.turn.threadId === one)!;
      const requestId = RuntimeRequestId.make("request:one");
      const providerTurnId = ProviderTurnId.make(`provider-turn:${turn.attemptId}`);
      const now = yield* DateTime.now;
      yield* Queue.offer(events, {
        type: "runtime_request.updated",
        driver: claude.driver,
        runtimeRequest: {
          id: requestId,
          nodeId: turn.rootNodeId,
          providerTurnId,
          nativeRequestRef: null,
          kind: "user_input",
          status: "pending",
          responseCapability: {
            type: "live",
            providerSessionId: turn.providerThread.providerSessionId!,
          },
          createdAt: yield* DateTime.now,
          resolvedAt: null,
        },
      });
      const { swarm } = yield* Fiber.join(waiting);
      expect(swarm.workers[0]!.state).toBe("blocked");
      const question = "Which setup guide should I update?";
      yield* Queue.offer(events, {
        type: "turn_item.updated",
        driver: claude.driver,
        turnItem: {
          id: TurnItemId.make("item:swarm-question"),
          threadId: one,
          runId: turn.runId,
          nodeId: turn.rootNodeId,
          providerThreadId: turn.providerThread.id,
          providerTurnId,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 5,
          status: "waiting",
          title: null,
          startedAt: now,
          completedAt: null,
          updatedAt: now,
          type: "user_input_request",
          requestId,
          questions: [{ id: "guide", header: "Guide", question, options: [] }],
        },
      });
      const updated = yield* eventually(
        groupOf(lead),
        ({ workers }) => workers[0]?.pendingRequest?.summary === question,
      );
      expect(updated.workers[0]?.pendingRequest).toMatchObject({
        id: requestId,
        summary: question,
      });
    }),
  ),
);

it.live("worker activity shows the latest command output line", () =>
  onMachine((machine) =>
    Effect.gen(function* () {
      yield* openLead(machine);
      const { workers } = yield* (yield* swarms).start(scopeOf(lead), {
        leadThreadId: lead,
        tasks: [read("Check setup")],
      });
      const threadId = workers[0]!.threadId!;
      yield* working(machine, threadId);
      const output = yield* CommandOutputHub.CommandOutputHub;
      yield* output.append({
        threadId,
        itemId: TurnItemId.make("item:swarm-command"),
        chunk: "Preparing\nSetup is ready\n",
      });
      const group = yield* eventually(
        groupOf(lead),
        ({ workers }) => workers[0]?.lastLine === "Setup is ready",
      );
      expect(group.workers[0]?.lastLine).toBe("Setup is ready");
      yield* machine.end(threadId, "completed", "Setup checked.");
      const finished = yield* eventually(groupOf(lead), ({ counts }) => counts.done === 1);
      expect(finished.workers[0]?.lastLine).not.toBe("Setup is ready");
    }),
  ),
);

it.live("a worker that waited and cannot start tells its lead why", () =>
  onMachine(
    (machine) =>
      Effect.gen(function* () {
        yield* openLead(machine);
        const { workers } = yield* (yield* swarms).start(scopeOf(lead), {
          leadThreadId: lead,
          tasks: [read("One"), read("Two", { provider: "nobody" })],
        });
        yield* working(machine, workers[0]!.threadId!);
        yield* machine.end(lead, "completed");
        yield* machine.end(workers[0]!.threadId!, "completed", "Done.");
        const failed = yield* eventually(groupOf(lead), ({ counts }) => counts.failed === 1);
        expect(failed.workers[1]!.reason).toContain("nobody");
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        yield* eventually(orchestrator.getThreadProjection(lead), ({ messages }) =>
          messages.some(({ text }) => text.includes("could not start") && text.includes("nobody")),
        );
      }),
    { swarmWorkerLimit: 1 },
  ),
);

it.live("a restarted server tells the lead of a failed start that it had not heard of", () =>
  Effect.gen(function* () {
    const machine = yield* makeMachine();
    yield* Effect.gen(function* () {
      yield* openLead(machine);
      const { workers } = yield* (yield* swarms).start(scopeOf(lead), {
        leadThreadId: lead,
        tasks: [read("One", { provider: "nobody" }), read("Two", { provider: "nobody" })],
      });
      expect(workers.map(({ state }) => state)).toEqual(["failed", "failed"]);
      yield* machine.end(lead, "completed");
    }).pipe(Effect.provide(machine.serverLayer()));
    // The server ended after it wrote the failure and before it told the lead.
    yield* machine.sql((sql) => sql`UPDATE swarm_workers SET told = 0`);

    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* eventually(
        orchestrator.getThreadProjection(lead),
        ({ messages }) =>
          messages.filter(({ text }) => text.includes("could not start")).length === 2,
      );
    }).pipe(Effect.provide(machine.serverLayer()));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("tells the lead once about a worker whose computer stays off", () =>
  onMachine(
    (machine) =>
      Effect.gen(function* () {
        yield* (yield* ProjectService.ProjectService).create({
          commandId: CommandId.make("create-project"),
          projectId: ProjectId.make("project:swarm"),
          title: "Swarm",
          workspaceRoot: machine.cwd,
        });
        yield* openLead(machine);
        const service = yield* swarms;
        const { swarmId } = yield* service.start(scopeOf(lead), {
          leadThreadId: lead,
          tasks: [{ task: "Read it." }],
        });
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const told = Effect.map(orchestrator.getThreadProjection(lead), ({ messages }) =>
          messages.filter(({ text }) => text.includes("still waits for a computer")),
        );
        expect(yield* told).toEqual([]);
        yield* machine.sql(
          (sql) => sql`UPDATE swarm_workers SET created_at = '2026-01-01T00:00:00.000Z'`,
        );
        yield* service.setRunOn(swarmId, null);
        const [message] = yield* eventually(told, (found) => found.length > 0);
        expect(message!.text).toContain("Could not reach this computer.");
        yield* service.setRunOn(swarmId, null);
        yield* eventually(groupOf(lead), ({ waitingFor }) => waitingFor === "machine");
        expect(yield* told).toHaveLength(1);
      }),
    { swarmRunOn: "mini" },
  ),
);

it.live("the tool gives agents short rows, and only a full-access client directs a group", () =>
  onMachine((machine) =>
    Effect.gen(function* () {
      yield* openLead(machine);
      const tasks = [{ task: "Review it", shared: true }];
      const started = yield* callTool(scopeOf(lead), { action: "start", tasks });
      expect(started).toEqual({
        group: expect.stringMatching(/^swarm-/),
        counts: { queued: 0, working: 1, blocked: 0, done: 0, failed: 0, stopped: 0 },
        workers: [
          {
            worker: expect.stringMatching(/^worker-/),
            title: "Review it",
            state: "working",
            taskId: expect.any(String),
            threadId: expect.any(String),
          },
        ],
        next: expect.stringContaining("results wake you"),
      });

      const refused = yield* callTool(personScope("approval-required"), {
        action: "stop",
        group: started.group,
      });
      expect(refused.code).toBe("capability_denied");
      const joined = yield* callTool(personScope("full-access"), {
        action: "start",
        threadId: lead,
        tasks,
      });
      expect(joined.group).toBe(started.group);
      yield* callTool(personScope("full-access"), { action: "stop", group: started.group });
      const listed = yield* callTool(personScope("full-access"), { action: "list" });
      expect(listed.swarms[0].counts.stopped).toBe(2);
      expect(listed).toMatchObject({ running: 0, limit: 16 });
    }),
  ),
);

it.live.each([true, false])("delivers current clash episodes only when enabled (%s)", (enabled) =>
  Effect.gen(function* () {
    const detected = yield* SubscriptionRef.make<ReadonlyArray<CollisionClash>>([]);
    const observed = yield* Queue.unbounded<void>();
    const scanned = yield* Queue.unbounded<ReadonlyArray<CollisionClash>>();
    yield* onMachine(
      (machine) =>
        Effect.gen(function* () {
          yield* (yield* ProjectService.ProjectService).create({
            commandId: CommandId.make("create-clash-project"),
            projectId: ProjectId.make("project:swarm"),
            title: "Clash project",
            workspaceRoot: machine.cwd,
          });
          yield* openLead(machine);
          const service = yield* swarms;
          const group = yield* service.start(scopeOf(lead), {
            leadThreadId: lead,
            tasks: [read("Worker A"), read("Worker B")],
          });
          const [a, b] = group.workers;
          const side = { path: "greet.ts", before: "return 0;", after: "return 1;" };
          const clash = {
            id: "greet-clash",
            kind: "both",
            symbol: "greet",
            path: side.path,
            left: { ...side, threadIds: [a!.threadId!], title: "Worker A" },
            right: { ...side, threadIds: [b!.threadId!], title: "Worker B" },
          } as const;
          const edited = {
            ...clash,
            id: "edited-clash",
            left: { ...clash.left, after: "return 2;" },
          };
          const merged = { ...clash, id: "merged-clash", symbol: "merged" };
          yield* SubscriptionRef.set(detected, [merged]);
          yield* Queue.take(observed);
          yield* SubscriptionRef.set(detected, []);
          yield* Queue.take(observed);
          yield* machine.end(lead, "completed");

          const orch = yield* Orchestrator.OrchestratorV2;
          yield* eventually(orch.getThreadShell(lead), (shell) => shell?.activeRunId === null);
          const readNotices = orch.getThreadRecords(lead, ["messages"]);
          const notice = "Worker A and Worker B both changed greet in greet.ts.";
          yield* SubscriptionRef.set(detected, [clash]);
          if (!enabled) {
            const saw = (id: string) =>
              Stream.fromQueue(scanned).pipe(
                Stream.filter((clashes) => clashes.some((entry) => entry.id === id)),
                Stream.runHead,
              );
            yield* saw(clash.id);
            yield* SubscriptionRef.set(detected, [edited]);
            yield* saw(edited.id);
            expect((yield* readNotices).messages.some(({ text }) => text === notice)).toBe(false);
            return;
          }
          yield* eventually(readNotices, ({ messages }) =>
            messages.some(({ text }) => text === notice),
          );
          yield* working(machine, lead, 2);
          const other = { ...clash, id: "other-clash", symbol: "other" };
          yield* SubscriptionRef.set(detected, [edited, other]);
          yield* machine.end(lead, "completed");
          const seen = yield* eventually(readNotices, ({ messages }) =>
            messages.some(
              ({ text }) => text === "Worker A and Worker B both changed other in greet.ts.",
            ),
          );
          expect(seen.messages.filter(({ text }) => text === notice)).toHaveLength(1);
          expect(seen.messages.some(({ text }) => text.includes("both changed merged"))).toBe(
            false,
          );
          yield* SubscriptionRef.set(detected, []);
          expect((yield* groupOf(lead)).clashes).toBeUndefined();
        }),
      { swarmTellClashes: enabled },
      undefined,
      {
        snapshot: SubscriptionRef.get(detected).pipe(
          Effect.tap((clashes) => Queue.offer(scanned, clashes)),
          Effect.map((clashes) => ({ clashes, pendingThreadIds: [] })),
        ),
        refresh: Effect.succeed(true),
        changes: Effect.succeed(
          SubscriptionRef.changes(detected).pipe(
            Stream.drop(1),
            Stream.tap(() => Queue.offer(observed, undefined)),
            Stream.as(undefined),
          ),
        ),
        tell: () => Effect.void,
      },
    );
  }),
);

it.live("the window sees groups created by an agent and can stop them", () =>
  onMachine((machine) =>
    Effect.gen(function* () {
      yield* openLead(machine);
      const side = {
        threadIds: [lead],
        title: "Lead",
        path: "sample.ts",
        before: "return 0;",
        after: "return 1;",
      };
      const clash = {
        id: "clash:sample",
        kind: "both",
        symbol: "sample",
        path: side.path,
        left: side,
        right: { ...side, threadIds: [ThreadId.make("thread:other")], title: "Other" },
      } as const;
      let told: string | undefined;
      const collisionLayer = Layer.succeed(CollisionGuard.CollisionGuardService, {
        snapshot: Effect.succeed({ clashes: [clash], pendingThreadIds: [] }),
        refresh: Effect.succeed(true),
        changes: Effect.succeed(Stream.empty),
        tell: (id: string) =>
          Effect.sync(() => {
            told = id;
          }),
      });
      const scopes = [
        AuthOrchestrationReadScope,
        AuthOrchestrationOperateScope,
        AuthFilesystemReadScope,
      ];
      const client = yield* RpcTest.makeClient(Ws.SwarmWsRpcGroup).pipe(
        Effect.provide(
          Ws.layerSwarmWsRpc(environmentId, AuthSessionId.make("test-window"), scopes, false).pipe(
            Layer.provide(collisionLayer),
            Layer.merge(RpcAuthorization.layer(scopes)),
            Layer.merge(
              RpcInstrumentation.makeRpcInstrumentationLayer({
                userAgent: undefined,
                surface: undefined,
              }),
            ),
          ),
        ),
      );
      const visible = yield* client[WS_METHODS.swarmSubscribe]({ clashesOnly: true }).pipe(
        Stream.runHead,
      );
      expect(Option.getOrThrow(visible).clashes).toEqual([clash]);
      yield* client[WS_METHODS.swarmTellClash]({ id: clash.id });
      expect(told).toBe(clash.id);
      const updates = client[WS_METHODS.swarmSubscribe]({ threadId: lead });
      const waiting = yield* updates.pipe(
        Stream.filter(({ swarms }) => swarms.length > 0),
        Stream.runHead,
        Effect.forkChild,
      );
      const [started, fromWindow] = yield* Effect.all(
        [
          callTool(scopeOf(lead), { action: "start", tasks: [read("Check the setup guide")] }),
          client[WS_METHODS.swarmStart]({ leadThreadId: lead, tasks: [read("Check the readme")] }),
        ],
        { concurrency: 2 },
      );
      expect(fromWindow.swarmId).toBe(started.group);
      const result = Option.getOrThrow(yield* Fiber.join(waiting));
      expect(result.swarms[0]?.swarmId).toBe(started.group);

      yield* client[WS_METHODS.swarmStop]({ swarmId: started.group });
      yield* eventually(groupOf(lead), ({ counts }) => counts.stopped === 2);
      const listed = yield* callTool(personScope("full-access"), { action: "list" });
      expect(listed.swarms).toMatchObject([{ swarmId: started.group, counts: { stopped: 2 } }]);
    }).pipe(Effect.scoped),
  ),
);

it.live("preserves explicit isolation and serializes shared workers in a plain folder", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "swarm-plain-" });
    yield* onMachine((machine) =>
      Effect.gen(function* () {
        yield* (yield* ProjectService.ProjectService).create({
          commandId: CommandId.make("create-plain-project"),
          projectId: ProjectId.make("project:swarm"),
          title: "Plain project",
          workspaceRoot: root,
        });
        yield* openLead(machine, "full-access", undefined, lead, null);
        const service = yield* swarms;
        const { workers } = yield* service.start(scopeOf(lead), {
          leadThreadId: lead,
          tasks: [
            { task: "Isolate this", shared: false },
            { task: "First" },
            { task: "Second", shared: true },
          ],
        });
        expect(workers.slice(1).map(({ state }) => state)).toEqual(["working", "queued"]);
        expect((yield* groupOf(lead)).waitingDetail).toBe("folder");
        const isolated = workers[0]!.threadId;
        if (isolated !== null) {
          const orch = yield* Orchestrator.OrchestratorV2;
          expect((yield* orch.getThreadShell(isolated))?.worktreePath).not.toBe(root);
        }
        yield* service.stop(scopeOf(lead), { workerId: workers[1]!.workerId });
        const next = yield* eventually(
          groupOf(lead),
          ({ workers }) => workers[2]?.state === "working" && workers[2].threadId !== null,
        );
        expect(next.workers[2]?.threadId).toBeTruthy();
      }),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("counts changed files relative to the task folder across nested repositories", () =>
  onMachine((machine) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const git = yield* GitVcsDriver.GitVcsDriver;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-swarm-nested-" });
      const trackedFolders = yield* Effect.forEach(
        ["api", "web"],
        Effect.fnUntraced(function* (name) {
          const checkout = path.join(root, name);
          yield* git.execute({
            operation: "test.swarm.nested.clone",
            cwd: root,
            args: ["clone", "--local", "--", machine.cwd, checkout],
          });
          return { name, path: checkout };
        }),
      );
      yield* (yield* ProjectService.ProjectService).create({
        commandId: CommandId.make("create-project"),
        projectId: ProjectId.make("project:swarm"),
        title: "Nested project",
        workspaceRoot: root,
        trackedFolders,
      });
      yield* openLead({ ...machine, cwd: root });
      const service = yield* swarms;
      const {
        workers: [worker],
      } = yield* service.start(scopeOf(lead), {
        leadThreadId: lead,
        tasks: [{ task: "Change both repositories." }],
      });
      yield* working(machine, worker!.threadId!);
      const shell = yield* (yield* Orchestrator.OrchestratorV2).getThreadShell(worker!.threadId!);
      const checkout = shell!.worktreePath!;
      yield* fs.writeFileString(path.join(checkout, "api", "README.md"), "API update.\n");
      yield* fs.writeFileString(path.join(checkout, "web", "README.md"), "Web update.\n");
      yield* fs.writeFileString(path.join(checkout, "web", "draft.txt"), "Web draft.\n");
      yield* git.execute({
        operation: "test.swarm.nested.commit",
        cwd: path.join(checkout, "api"),
        args: [
          "-c",
          "user.name=Test",
          "-c",
          "user.email=test@example.com",
          "commit",
          "-am",
          "Update API",
        ],
      });

      const { worker: actual } = yield* service.read(personScope("full-access"), worker!.workerId);
      expect(actual.changedFiles).toEqual({
        count: 3,
        paths: ["api/README.md", "web/README.md", "web/draft.txt"],
      });
    }),
  ),
);

it.live("workers that ask for a reply stay blocked even with work to review", () =>
  onMachine(
    (machine) =>
      Effect.gen(function* () {
        yield* (yield* ProjectService.ProjectService).create({
          commandId: CommandId.make("create-project"),
          projectId: ProjectId.make("project:swarm"),
          title: "Swarm",
          workspaceRoot: machine.cwd,
        });
        yield* openLead(machine);
        const service = yield* swarms;
        const { workers } = yield* service.start(scopeOf(lead), {
          leadThreadId: lead,
          tasks: [{ task: "Ask" }, { task: "Look" }, { task: "Write" }],
        });
        const [ask, look, write] = workers.map(({ threadId }) => threadId!);
        for (const threadId of [ask!, look!, write!]) yield* working(machine, threadId);
        const written = yield* (yield* Orchestrator.OrchestratorV2).getThreadShell(write!);
        const path = yield* Path.Path;
        yield* (yield* FileSystem.FileSystem).writeFileString(
          path.join(written!.worktreePath!, "new.txt"),
          "New.\n",
        );
        const question = "Another agent sent this message. I'll need your authorization.";
        yield* machine.end(
          ask!,
          "completed",
          `I looked at it.\n\n${question}\n\nThe draft is in notes.md.`,
        );
        yield* machine.end(look!, "completed", "Nothing is wrong here.");
        yield* machine.end(write!, "completed", "Written. Do you want more?");
        yield* eventually(statesOf(lead), (states) => states === "blocked done blocked");
        const waited = yield* service.wait(scopeOf(lead), { until: "all" });
        expect(waited.swarm.workers[0]?.reason).toBe(question);
        expect(waited.swarm.workers[2]?.reason).toContain("Do you want more?");
        expect(waited.results).toHaveLength(3);
      }),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      revision: Effect.succeed(0),
      generateText: async () => {
        throw new Error("unexpected inference");
      },
      decide: () => Effect.succeed({ choice: "report", confidence: 0.99, by: "model" }),
      chooseName: () => Effect.die("unexpected search"),
      status: () => Effect.die("unexpected status request"),
      act: () => Effect.die("unexpected settings request"),
    },
  ),
);

it.live("swarm lists return while the model checks an indirect question", () =>
  Effect.gen(function* () {
    const asked = yield* Deferred.make<string>();
    const response = yield* Deferred.make<void>();
    yield* onMachine(
      (machine) =>
        Effect.gen(function* () {
          yield* (yield* ProjectService.ProjectService).create({
            commandId: CommandId.make("create-project"),
            projectId: ProjectId.make("project:swarm"),
            title: "Swarm",
            workspaceRoot: machine.cwd,
          });
          yield* openLead(machine);
          const swarm = yield* swarms;
          const {
            workers: [worker],
          } = yield* swarm.start(scopeOf(lead), {
            leadThreadId: lead,
            tasks: [{ task: "Prepare the migration" }],
          });
          const threadId = worker!.threadId!;
          yield* working(machine, threadId);
          const first = "There are two compatible layouts for this release.";
          const closing = "The working draft is in notes.md.";
          yield* machine.end(threadId, "completed", `${first}\n\n${closing}`);
          yield* eventually(statesOf(lead), (states) => states === "done");
          expect(yield* Deferred.await(asked)).toEqual(`${first}\n\n${closing}`);
          expect(yield* statesOf(lead)).toBe("done");
          yield* Deferred.succeed(response, undefined);
          const group = yield* eventually(
            groupOf(lead),
            (group) => group.workers[0]?.state === "blocked",
          );
          expect(group.workers[0]?.reason).toContain(first);
        }),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        revision: Effect.succeed(0),
        generateText: async () => {
          throw new Error("unexpected inference");
        },
        decide: (request) =>
          Deferred.succeed(asked, request.state.text ?? "").pipe(
            Effect.andThen(Deferred.await(response)),
            Effect.as({ choice: "question", confidence: 0.99, by: "model" }),
          ),
        chooseName: () => Effect.die("unexpected search"),
        status: () => Effect.die("unexpected status request"),
        act: () => Effect.die("unexpected settings request"),
      },
    );
  }),
);

it.live("a worker that changes files gets its own worktree and branch", () =>
  onMachine((machine) =>
    Effect.gen(function* () {
      yield* (yield* ProjectService.ProjectService).create({
        commandId: CommandId.make("create-project"),
        projectId: ProjectId.make("project:swarm"),
        title: "Swarm",
        workspaceRoot: machine.cwd,
      });
      yield* openLead(machine);
      const { workers } = yield* (yield* swarms).start(scopeOf(lead), {
        leadThreadId: lead,
        tasks: [{ task: "Write one" }, { task: "Write two" }],
      });
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const folders: Array<string | null | undefined> = [];
      for (const worker of workers) {
        yield* working(machine, worker.threadId!);
        folders.push((yield* orchestrator.getThreadShell(worker.threadId!))?.worktreePath);
      }
      expect(new Set([...folders, machine.cwd, null, undefined]).size).toBe(5);
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const git = yield* GitVcsDriver.GitVcsDriver;
      const checkout = folders[0]!;
      yield* fs.writeFileString(path.join(checkout, "README.md"), "A changed readme.\n");
      yield* fs.writeFileString(path.join(checkout, "draft.txt"), "Still untracked.\n");
      yield* git.execute({
        operation: "test.swarm.commit",
        cwd: checkout,
        args: ["commit", "-am", "Update readme"],
      });
      const tip = yield* git.execute({
        operation: "test.swarm.tip",
        cwd: checkout,
        args: ["rev-parse", "HEAD"],
      });
      yield* git.execute({
        operation: "test.swarm.merge",
        cwd: machine.cwd,
        args: ["merge", "--ff-only", tip.stdout.trim()],
      });

      const {
        swarms: [group],
      } = yield* (yield* swarms).list(personScope("full-access"), lead);
      const after = group!.workers;
      expect(new Set(after.map(({ branch }) => branch)).size).toBe(2);
      expect(after[0]!.changedFiles).toEqual({ count: 2, paths: ["README.md", "draft.txt"] });
      expect(after[1]!.changedFiles).toEqual({ count: 0, paths: [] });
    }),
  ),
);

it.live("says what the copies miss at the start, and what a worker left at the end", () =>
  onMachine((machine) =>
    Effect.gen(function* () {
      yield* (yield* ProjectService.ProjectService).create({
        commandId: CommandId.make("create-project"),
        projectId: ProjectId.make("project:swarm"),
        title: "Swarm",
        workspaceRoot: machine.cwd,
      });
      yield* openLead(machine);
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tasks = { action: "start", tasks: [{ task: "Write" }] };
      const clean = yield* callTool(scopeOf(lead), tasks);
      expect(clean.next).not.toContain("do not have");
      yield* fs.writeFileString(path.join(machine.cwd, "plan.md"), "Only the lead has this.\n");
      const started = yield* callTool(scopeOf(lead), tasks);
      expect(started.next).toContain("plan.md");
      expect(started.next).toContain("do not have");

      const { workers } = yield* groupOf(lead);
      const worker = workers[1]!;
      yield* working(machine, worker.threadId!);
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const checkout = (yield* orchestrator.getThreadShell(worker.threadId!))!.worktreePath!;
      yield* fs.writeFileString(path.join(checkout, "draft.txt"), "Not committed.\n");
      yield* machine.end(
        worker.threadId!,
        "completed",
        `${"I looked at many files. ".repeat(300)}The test still fails.`,
      );
      yield* eventually(groupOf(lead), ({ counts }) => counts.done === 1);
      const waited = yield* (yield* swarms).wait(scopeOf(lead), { until: "any" });
      expect(waited.swarm.workers[1]!.reason).toContain("draft.txt");
      const [result] = waited.results;
      expect(result!.cut).toBe(true);
      expect(result!.text.length).toBeLessThanOrEqual(2_000);
      expect(result!.text).toContain("The test still fails.");
    }),
  ),
);

it.live("makes no chat for a race that cannot start", () =>
  onMachine((machine) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      yield* fs.remove(`${machine.cwd}/.git`, { recursive: true });
      const projectId = ProjectId.make("project:swarm");
      yield* (yield* ProjectService.ProjectService).create({
        commandId: CommandId.make("create-plain-project"),
        projectId,
        title: "Plain",
        workspaceRoot: machine.cwd,
      });
      const failure = yield* (yield* swarms)
        .raceStart(personScope("full-access"), {
          leadThreadId: lead,
          task: "Fix the test",
          createThread: {
            projectId,
            title: "Fix the test",
            modelSelection: { instanceId: claude.instanceId, model: claude.model },
            runtimeMode: "full-access",
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
          },
          agents: [codex, codex],
        })
        .pipe(Effect.flip);
      expect(failure.message).toBe("This folder is not a Git repository.");
      expect(yield* (yield* Orchestrator.OrchestratorV2).getThreadShell(lead)).toBeNull();
    }),
  ),
);

it.live("a racer whose answer has a question is done, so the race finishes", () =>
  onMachine((machine) =>
    Effect.gen(function* () {
      yield* (yield* ProjectService.ProjectService).create({
        commandId: CommandId.make("create-race-question-project"),
        projectId: ProjectId.make("project:swarm"),
        title: "Race",
        workspaceRoot: machine.cwd,
      });
      yield* createLead(machine);
      const { workers } = yield* (yield* swarms).raceStart(personScope("full-access"), {
        leadThreadId: lead,
        task: "Fix the test",
        agents: [codex, codex],
      });
      for (const { threadId } of workers) yield* working(machine, threadId!);
      yield* machine.end(workers[0]!.threadId!, "completed", "Fixed. Do you want more?");
      yield* machine.end(workers[1]!.threadId!, "completed", "Fixed.");
      yield* eventually(statesOf(lead), (states) => states === "done done");
    }),
  ),
);

it.live("shows no clash between racers through what a racer started", () =>
  Effect.gen(function* () {
    const detected = yield* SubscriptionRef.make<ReadonlyArray<CollisionClash>>([]);
    yield* onMachine(
      (machine) =>
        Effect.gen(function* () {
          yield* (yield* ProjectService.ProjectService).create({
            commandId: CommandId.make("create-race-helpers-project"),
            projectId: ProjectId.make("project:swarm"),
            title: "Race",
            workspaceRoot: machine.cwd,
          });
          yield* createLead(machine);
          const service = yield* swarms;
          const { workers: racers } = yield* service.raceStart(personScope("full-access"), {
            leadThreadId: lead,
            task: "Fix the test",
            agents: [codex, codex],
          });
          const [first, second] = racers.map(({ threadId }) => threadId!);
          yield* working(machine, second!);
          const { workers } = yield* service.start(scopeOf(second!), {
            leadThreadId: second!,
            tasks: [read("Look around")],
          });
          const helper = workers[0]!.threadId!;
          const side = { path: "fix.txt", before: "before", after: "after", title: "Racer" };
          const clash = (left: ReadonlyArray<ThreadId>, right: ReadonlyArray<ThreadId>) => ({
            id: "helper-clash",
            kind: "both" as const,
            symbol: "fix",
            path: side.path,
            left: { ...side, threadIds: left },
            right: { ...side, threadIds: right },
          });
          const shown = (entry: CollisionClash) =>
            SubscriptionRef.set(detected, [entry]).pipe(
              Effect.andThen(service.list(personScope("full-access"), lead)),
              Effect.map(({ swarms }) => swarms.some((group) => group.clashes !== undefined)),
            );
          expect(yield* shown(clash([first!], [second!, helper]))).toBe(false);
          expect(yield* shown(clash([first!], [helper]))).toBe(false);
          expect(yield* shown(clash([second!], [helper]))).toBe(true);
          expect(yield* shown(clash([first!], [ThreadId.make("thread:outside")]))).toBe(true);
        }),
      undefined,
      undefined,
      {
        snapshot: Effect.map(SubscriptionRef.get(detected), (clashes) => ({
          clashes,
          pendingThreadIds: [],
        })),
        refresh: Effect.succeed(true),
        changes: Effect.succeed(Stream.empty),
        tell: () => Effect.void,
      },
    );
  }),
);

const raceAlternativesForKeepAndUndo = [
  "working",
  "locked",
  "shared",
  "nested",
  "lead-changed",
  "winner-changed",
  "late-checkout",
  "program-running",
  "undo-new-run",
  "winner-copy-gone",
  "local-files",
] as const;

it.live.each(raceAlternativesForKeepAndUndo)(
  "keeps a race result with a %s alternative",
  (alternative) =>
    Effect.gen(function* () {
      const detected = yield* SubscriptionRef.make<ReadonlyArray<CollisionClash>>([]);
      const aboutToResolve = yield* Deferred.make<void>();
      const keepMayResume = yield* Deferred.make<void>();
      let pauseResolve = false;
      let startingPath: string | undefined;
      yield* onMachine(
        (machine) =>
          Effect.gen(function* () {
            yield* (yield* ProjectService.ProjectService).create({
              commandId: CommandId.make("create-race-project"),
              projectId: ProjectId.make("project:swarm"),
              title: "Race",
              workspaceRoot: machine.cwd,
            });
            const orchestrator = yield* Orchestrator.OrchestratorV2;
            const service = yield* swarms;
            const scope = personScope("full-access");
            const dirtyFile = `${machine.cwd}/my-edit.txt`;
            yield* (yield* FileSystem.FileSystem).writeFileString(dirtyFile, "my edit");
            const raceContext = {
              version: 1,
              records: [
                {
                  version: 1,
                  contextId: ComposerContextId.make("terminal-context"),
                  label: "Build output",
                  kind: "terminal",
                  terminalId: "terminal",
                  terminalLabel: "Build",
                  lineStart: 1,
                  lineEnd: 1,
                  text: "The test failed",
                },
              ],
            } as const;
            const raceAttachment = {
              id: ChatAttachmentId.make(createPendingAttachmentId("txt")),
              type: "file",
              name: "evidence.txt",
              mimeType: "text/plain",
              sizeBytes: 1,
            } as const;
            const attachmentFs = yield* FileSystem.FileSystem;
            const { attachmentsDir } = yield* ServerConfig.ServerConfig;
            yield* attachmentFs.makeDirectory(attachmentsDir, { recursive: true });
            yield* attachmentFs.writeFileString(
              resolveAttachmentPath({ attachmentsDir, attachment: raceAttachment })!,
              "a",
            );
            const effort = { id: "reasoningEffort", value: "low", label: "Low" } as const;
            const request = {
              leadThreadId: lead,
              task: "Fix the test",
              ...(alternative === "working"
                ? { attachments: [raceAttachment], context: raceContext }
                : {}),
              createThread: {
                projectId: ProjectId.make("project:swarm"),
                title: "Fix the test",
                modelSelection: { instanceId: claude.instanceId, model: claude.model },
                runtimeMode: "full-access",
                interactionMode: "default",
                workspaceStrategy: { type: "root" },
              },
              agents: [alternative === "working" ? { ...codex, effort } : codex, codex],
            } as const;
            const group = yield* service.raceStart(scope, request);
            const replayed = yield* service.raceStart(scope, request);
            expect(replayed.swarmId).toBe(group.swarmId);
            expect(replayed.workers.map(({ workerId }) => workerId)).toEqual(
              group.workers.map(({ workerId }) => workerId),
            );
            const [winner, loser] = group.workers;
            expect(winner?.threadId).not.toBeNull();
            expect(loser?.threadId).not.toBeNull();
            yield* working(machine, winner!.threadId!);
            yield* working(machine, loser!.threadId!);
            expect(yield* service.raceStatuses()).toEqual([{ threadId: lead, status: "working" }]);
            if (alternative === "working") {
              expect(winner?.effort).toEqual(effort);
              expect(replayed.workers[0]?.effort).toEqual(effort);
              expect(loser?.effort).toBeUndefined();
              expect(
                (yield* orchestrator.getThreadShell(winner!.threadId!))?.modelSelection.options,
              ).toContainEqual({ id: "reasoningEffort", value: "low" });
              const attachmentPaths: string[] = [];
              const attachmentIds = new Set<string>();
              for (const threadId of [lead, winner!.threadId!, loser!.threadId!]) {
                const { messages } = yield* orchestrator.getThreadRecords(threadId, ["messages"]);
                const prompt = messages.find(({ role }) => role === "user");
                expect(prompt).toMatchObject({
                  attachments: [{ name: raceAttachment.name, sizeBytes: 1 }],
                  context: raceContext,
                });
                const attachment = prompt!.attachments[0]!;
                attachmentIds.add(attachment.id);
                attachmentPaths.push(resolveAttachmentPath({ attachmentsDir, attachment })!);
                expect(
                  yield* attachmentFs.readFileString(
                    resolveAttachmentPath({ attachmentsDir, attachment })!,
                  ),
                ).toBe("a");
              }
              expect(attachmentIds.size).toBe(3);
              const [leadFile, winnerFile, loserFile] = attachmentPaths;
              yield* attachmentFs.writeFileString(winnerFile!, "b");
              expect(yield* attachmentFs.readFileString(leadFile!)).toBe("a");
              expect(yield* attachmentFs.readFileString(loserFile!)).toBe("a");
            }

            const side = { path: "fix.txt", before: "before", after: "after", title: "Racer" };
            yield* SubscriptionRef.set(detected, [
              {
                id: "racer-clash",
                kind: "both",
                symbol: "fix",
                path: side.path,
                left: { ...side, threadIds: [winner!.threadId!] },
                right: { ...side, threadIds: [loser!.threadId!] },
              },
            ]);
            expect((yield* groupOf(lead)).clashes).toBeUndefined();
            const crossRace = {
              id: "other-race-clash",
              kind: "both" as const,
              symbol: "fix",
              path: side.path,
              left: { ...side, threadIds: [winner!.threadId!] },
              right: { ...side, threadIds: [lead] },
            };
            yield* SubscriptionRef.set(detected, [crossRace]);
            const fs = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const selected = (yield* orchestrator.getThreadShell(winner!.threadId!))?.worktreePath;
            const other = (yield* orchestrator.getThreadShell(loser!.threadId!))?.worktreePath;
            expect(selected).toBeTruthy();
            expect(other).toBeTruthy();
            yield* fs.writeFileString(path.join(selected!, "fix.txt"), "fixed\n");
            yield* fs.writeFileString(path.join(other!, "draft.txt"), "another attempt\n");
            yield* machine.end(
              winner!.threadId!,
              "completed",
              "Fixed.",
              selected!,
              "npm test && git diff --check",
            );
            const compared = yield* eventually(
              groupOf(lead),
              (group) => group.race?.results[winner!.workerId] != null,
            );
            expect(compared.race?.results[winner!.workerId]).toMatchObject({
              files: 1,
              lines: 1,
              checks: "passed",
              checkCommands: ["npm test && git diff --check"],
              callers: null,
            });
            expect(machine.turns.filter(({ turn }) => turn.threadId === lead)).toHaveLength(0);
            expect(
              (yield* orchestrator.getThreadRecords(lead, ["messages"])).messages.map(
                ({ text }) => text,
              ),
            ).toEqual(["Fix the test"]);
            expect((yield* orchestrator.getThreadProjection(lead)).messages).toEqual(
              expect.arrayContaining([
                expect.objectContaining({ role: "user", text: "Fix the test" }),
              ]),
            );

            expect(yield* service.raceStatuses()).toEqual([{ threadId: lead, status: "working" }]);
            const input = { swarmId: group.swarmId, leadThreadId: lead };
            const keep = { type: "keep", workerId: winner!.workerId, discard: false } as const;
            // The folder was not committed, and it moves on while the agents work.
            expect(yield* fs.readFileString(path.join(selected!, "my-edit.txt"))).toBe("my edit");
            yield* fs.writeFileString(dirtyFile, "keep my edit");
            const confirmed = {
              ...input,
              action: { ...keep, discard: true, discardWorkerIds: [loser!.workerId] },
            };
            expect(
              (yield* orchestrator.getThreadShell(loser!.threadId!))?.activeRunId,
            ).not.toBeNull();
            expect(yield* service.raceAction(scope, { ...input, action: keep })).toEqual({
              discardWorkerIds: [loser!.workerId],
            });
            expect(yield* fs.readFileString(path.join(other!, "draft.txt"))).toBe(
              "another attempt\n",
            );
            expect(yield* fs.exists(path.join(machine.cwd, "fix.txt"))).toBe(false);

            if (alternative === "program-running") {
              machine.programs.push(WATCH);
              expect(yield* service.raceAction(scope, confirmed)).toEqual({
                programs: [WATCH],
              });
              expect(yield* fs.exists(path.join(machine.cwd, "fix.txt"))).toBe(false);
              const { action } = confirmed;
              expect(
                yield* service.raceAction(scope, {
                  ...input,
                  action: {
                    ...action,
                    programsAnswer: { stop: [{ pid: WATCH.pid, startedAt: WATCH.startedAt }] },
                  },
                }),
              ).toBe("done");
              expect(machine.programs).toEqual([]);
              expect(yield* service.raceAction(scope, { ...input, action: { type: "undo" } })).toBe(
                "done",
              );
              return;
            }

            if (alternative === "winner-changed") {
              yield* fs.writeFileString(path.join(selected!, "fix.txt"), "edited after comparison");
              expect(yield* Effect.result(service.raceAction(scope, confirmed))).toMatchObject({
                _tag: "Failure",
                failure: { message: expect.stringContaining("selected folder changed") },
              });
              expect(
                (yield* orchestrator.getThreadShell(loser!.threadId!))?.activeRunId,
              ).not.toBeNull();
              expect(yield* fs.readFileString(path.join(other!, "draft.txt"))).toBe(
                "another attempt\n",
              );
              return;
            }
            if (alternative === "late-checkout") {
              startingPath = other!;
              expect(yield* service.raceAction(scope, { ...input, action: keep })).toEqual({
                discardWorkerIds: [loser!.workerId],
              });
              expect(yield* fs.exists(path.join(machine.cwd, "fix.txt"))).toBe(false);
              expect(yield* fs.readFileString(path.join(other!, "draft.txt"))).toBe(
                "another attempt\n",
              );
              expect(yield* service.raceAction(scope, confirmed)).toBe("done");
              expect(yield* fs.exists(other!)).toBe(false);
              return;
            }
            const git = yield* GitVcsDriver.GitVcsDriver;
            if (alternative === "local-files") {
              const { stdout } = yield* git.execute({
                operation: "test.race.exclude",
                cwd: other!,
                args: ["rev-parse", "--path-format=absolute", "--git-path", "info/exclude"],
              });
              yield* fs.makeDirectory(path.dirname(stdout.trim()), { recursive: true });
              yield* fs.writeFileString(stdout.trim(), ".env\n");
              yield* fs.writeFileString(path.join(other!, ".env"), "KEY=1\n");
              expect(yield* service.raceAction(scope, confirmed)).toBe("done");
              expect(yield* fs.readFileString(path.join(other!, ".env"))).toBe("KEY=1\n");
              expect(yield* fs.readFileString(path.join(other!, "draft.txt"))).toBe(
                "another attempt\n",
              );
              expect((yield* groupOf(lead)).race).toMatchObject({
                kept: winner!.workerId,
                cleanupPending: false,
                keptFolders: [{ workerId: loser!.workerId, files: [".env"] }],
              });
              return;
            }
            if (alternative === "lead-changed") {
              pauseResolve = true;
              const keeping = yield* service
                .raceAction(scope, confirmed)
                .pipe(Effect.result, Effect.forkChild);
              yield* Deferred.await(aboutToResolve);
              yield* say(lead, "Start a new run");
              yield* working(machine, lead);
              yield* Deferred.succeed(keepMayResume, undefined);
              expect(yield* Fiber.join(keeping)).toMatchObject({
                _tag: "Failure",
                failure: { message: expect.stringContaining("new run") },
              });
              expect(yield* fs.exists(path.join(machine.cwd, "fix.txt"))).toBe(false);
              return;
            }
            if (alternative === "shared" || alternative === "nested") {
              const foreign = ThreadId.make("thread:shared-loser");
              const worktree = alternative === "shared" ? other! : path.join(other!, "nested");
              if (alternative === "nested") yield* fs.makeDirectory(worktree);
              yield* createLead(machine, "full-access", undefined, foreign, worktree);
              expect(yield* Effect.result(service.raceAction(scope, confirmed))).toMatchObject({
                _tag: "Failure",
                failure: { message: expect.stringContaining("Another chat") },
              });
              expect(yield* fs.readFileString(path.join(other!, "draft.txt"))).toBe(
                "another attempt\n",
              );
              expect(yield* fs.exists(path.join(machine.cwd, "fix.txt"))).toBe(false);
              return;
            }
            if (alternative === "locked") {
              yield* machine.end(loser!.threadId!, "completed", "Alternative ready.", other!);
              yield* eventually(
                groupOf(lead),
                (group) => group.race?.results[loser!.workerId] != null,
              );
              expect(yield* service.raceStatuses()).toEqual([{ threadId: lead, status: "choose" }]);
              yield* git.execute({
                operation: "test.race.lock",
                cwd: machine.cwd,
                args: ["worktree", "lock", other!],
              });
              expect(yield* Effect.result(service.raceAction(scope, confirmed))).toMatchObject({
                _tag: "Failure",
                failure: { message: expect.stringContaining("The result was kept") },
              });
              expect(yield* fs.exists(other!)).toBe(true);
              expect(yield* service.raceAction(scope, { ...input, action: keep })).toEqual({
                discardWorkerIds: [loser!.workerId],
              });
            } else {
              expect(
                yield* Effect.all(
                  [service.raceAction(scope, confirmed), service.raceAction(scope, confirmed)],
                  { concurrency: 2 },
                ),
              ).toEqual(["done", "done"]);
              expect(yield* fs.exists(other!)).toBe(false);
            }

            expect(yield* fs.readFileString(path.join(machine.cwd, "fix.txt"))).toBe("fixed\n");
            if (alternative === "winner-copy-gone") {
              expect((yield* groupOf(lead)).race?.canUndo).toBe(true);
              yield* git.removeWorktree({ cwd: machine.cwd, path: selected!, force: true });
              expect((yield* groupOf(lead)).race?.canUndo).toBe(false);
              expect(
                yield* Effect.result(
                  service.raceAction(scope, { ...input, action: { type: "undo" } }),
                ),
              ).toMatchObject({
                _tag: "Failure",
                failure: { message: expect.stringContaining("only place with the result") },
              });
              expect(yield* fs.readFileString(path.join(machine.cwd, "fix.txt"))).toBe("fixed\n");
              return;
            }
            machine.programs.push(WATCH);
            const undoRace = { ...input, action: { type: "undo" } } as const;
            expect(yield* service.raceAction(scope, undoRace)).toEqual({
              programs: [WATCH],
            });
            expect(yield* fs.readFileString(path.join(machine.cwd, "fix.txt"))).toBe("fixed\n");
            machine.programs.length = 0;
            expect(yield* service.raceStatuses()).toEqual([]);
            if (alternative === "working") {
              const outside = ThreadId.make("thread:other-checkout");
              const folder = yield* fs.makeTempDirectoryScoped();
              const checkout = path.join(folder, "work");
              yield* git.execute({
                operation: "test.race.otherWorktree",
                cwd: machine.cwd,
                args: ["worktree", "add", "--detach", checkout],
              });
              yield* createLead(machine, "full-access", undefined, outside, checkout);
              const edited = path.join(selected!, "overlap.ts");
              yield* fs.writeFileString(edited, "export function value() { return 1; }\n");
              yield* fs.writeFileString(
                path.join(checkout, "overlap.ts"),
                "export function value() { return 2; }\n",
              );
              const detected = yield* Effect.gen(function* () {
                const guard = yield* CollisionGuard.CollisionGuardService;
                yield* guard.refresh;
                return yield* guard.snapshot;
              }).pipe(
                Effect.provide(
                  CollisionGuard.layer.pipe(
                    Layer.provide(
                      layerFoxWorkspace(
                        machine.cwd,
                        () => Effect.succeed(exited("")),
                        () => undefined,
                      ),
                    ),
                  ),
                ),
              );
              // Its result is in the project and it has not run since, so it carries no mark.
              expect(
                detected.clashes.some(
                  ({ left, right }) =>
                    (left.threadIds.includes(winner!.threadId!) &&
                      right.threadIds.includes(outside)) ||
                    (right.threadIds.includes(winner!.threadId!) &&
                      left.threadIds.includes(outside)),
                ),
              ).toBe(false);
              yield* fs.remove(edited);
            }
            if (alternative === "undo-new-run") {
              pauseResolve = true;
              const undo = yield* service
                .raceAction(scope, { ...input, action: { type: "undo" } })
                .pipe(Effect.result, Effect.forkChild);
              yield* Deferred.await(aboutToResolve);
              yield* say(lead, "Start a new run");
              yield* working(machine, lead);
              yield* Deferred.succeed(keepMayResume, undefined);
              expect(yield* Fiber.join(undo)).toMatchObject({
                _tag: "Failure",
                failure: { message: expect.stringContaining("new run") },
              });
              expect(yield* fs.readFileString(path.join(machine.cwd, "fix.txt"))).toBe("fixed\n");
              return;
            }
            expect(yield* service.raceAction(scope, { ...input, action: { type: "undo" } })).toBe(
              "done",
            );
            expect(yield* fs.exists(path.join(machine.cwd, "fix.txt"))).toBe(false);
            expect(yield* fs.readFileString(dirtyFile)).toBe("keep my edit");
            const undone = yield* groupOf(lead);
            if (alternative === "locked") {
              expect(undone.race?.availableWorkerIds).toEqual([winner!.workerId, loser!.workerId]);
              const keepOther = { ...keep, workerId: loser!.workerId };
              expect(yield* service.raceAction(scope, { ...input, action: keepOther })).toEqual({
                discardWorkerIds: [winner!.workerId],
              });
              expect(
                yield* service.raceAction(scope, {
                  ...input,
                  action: { ...keepOther, discard: true, discardWorkerIds: [winner!.workerId] },
                }),
              ).toBe("done");
              expect(yield* fs.readFileString(path.join(machine.cwd, "draft.txt"))).toBe(
                "another attempt\n",
              );
            } else {
              expect(undone.race?.availableWorkerIds).toEqual([winner!.workerId]);
              expect(yield* service.raceAction(scope, { ...input, action: keep })).toBe("done");
            }

            expect(yield* service.raceAction(scope, { ...input, action: { type: "undo" } })).toBe(
              "done",
            );
            const nextRace = yield* service.raceStart(scope, {
              leadThreadId: lead,
              messageId: MessageId.make("message:race:follow-up"),
              task: "Try a second approach",
              agents: [codex, codex],
            });
            yield* SubscriptionRef.set(detected, [
              {
                ...crossRace,
                right: { ...side, threadIds: [nextRace.workers[0]!.threadId!] },
              },
            ]);
            const raceGroups = (yield* service.list(scope, lead)).swarms;
            expect(raceGroups.every((group) => group.clashes?.[0]?.id === crossRace.id)).toBe(true);
            expect(
              (yield* orchestrator.getThreadRecords(lead, ["messages"])).messages.map(
                ({ text }) => text,
              ),
            ).toEqual(["Fix the test", "Try a second approach"]);
          }),
        undefined,
        undefined,
        {
          snapshot: Effect.map(SubscriptionRef.get(detected), (clashes) => ({
            clashes,
            pendingThreadIds: [],
          })),
          refresh: Effect.succeed(true),
          changes: Effect.succeed(SubscriptionRef.changes(detected).pipe(Stream.as(undefined))),
          tell: () => Effect.void,
        },
        Effect.suspend(() =>
          pauseResolve
            ? Deferred.succeed(aboutToResolve, undefined).pipe(
                Effect.andThen(Deferred.await(keepMayResume)),
              )
            : Effect.void,
        ),
        (path) => {
          if (path !== startingPath) return false;
          startingPath = undefined;
          return true;
        },
      );
    }),
);
