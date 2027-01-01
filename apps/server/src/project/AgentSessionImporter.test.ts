import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  type AgentSessionImportProgress,
  type AgentSessionSource,
  IMPORT_FREE_SPACE_RESERVE_BYTES,
  type WebChat,
} from "@t3tools/contracts/agentSessions";
import type { ApplicationStoredEvent } from "@t3tools/contracts/applicationEvent";
import { EventId, ProjectId, MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
  OrchestrationV2ProviderThread,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettingsError } from "@t3tools/contracts/settings";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as AcpRegistryRuntimeCoordinator from "@t3tools/provider-acp-registry/server/AcpRegistryRuntimeCoordinator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { FreeDiskBytes } from "../assets/AttachmentUpload.ts";
import * as ServerConfig from "../config.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as EffectOutbox from "../orchestration-v2/EffectOutbox.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as LegacyV1ThreadImporter from "../orchestration-v2/legacy/LegacyV1ThreadImporter.ts";
import * as ProjectionMaintenance from "../orchestration-v2/ProjectionMaintenance.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadViewers from "../orchestration-v2/ThreadViewers.ts";
import * as TurnItemPositionStore from "../orchestration-v2/TurnItemPositionStore.ts";
import { CLAUDE_MODEL_SELECTION, CODEX_MODEL_SELECTION } from "../../testkit/fixtures/shared.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as ProviderSessionRuntime from "../persistence/ProviderSessionRuntime.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ImportedHistory from "../orchestration-v2/importedHistory.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import { type HeldWork, listMemoryWork, MemoryWork } from "../background/memoryWork.ts";
import * as AgentSessionImporter from "./AgentSessionImporter.ts";
import * as AgentSessionScanner from "./AgentSessionScanner.ts";
import * as ProjectEnrichmentService from "./ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "./ProjectFaviconResolver.ts";
import * as ProjectService from "./ProjectService.ts";
import * as RepositoryIdentityResolver from "./RepositoryIdentityResolver.ts";
import * as T3ProjectFileLoader from "./T3ProjectFileLoader.ts";

const projectId = ProjectId.make("agent-session-import-project");
const timestamp = "2026-09-01T10:00:00.000Z";
const now = DateTime.makeUnsafe(timestamp);
const stores = Layer.mergeAll(
  EventStore.layer,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
).pipe(Layer.provideMerge(SqlitePersistence.layerMemory));
const persistence = Layer.mergeAll(
  stores,
  EventSink.layer.pipe(Layer.provide(stores)),
  ProviderSessionRuntime.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
  IdAllocator.layer,
  ProjectionMaintenance.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
).pipe(Layer.provideMerge(NodeCrypto.layerSecureRandom));

function candidate(
  modelSelection: typeof CODEX_MODEL_SELECTION,
  providerSessionId: string,
  provider: AgentSessionSource = "codex",
) {
  const providerInstanceId = modelSelection.instanceId;
  return {
    _tag: "Importable" as const,
    source: {
      provider,
      providerInstanceId,
      providerSessionId,
      filePath: `/tmp/${providerInstanceId}/${providerSessionId}.jsonl`,
      size: 100,
      mtimeMs: 2,
      device: 3,
      inode: 4,
      birthtimeMs: 1,
    },
    thread: {
      source: provider,
      providerInstanceId,
      providerSessionId,
      title: "Imported chat",
      model: modelSelection.model,
      contextTokens: null as number | null,
      createdAt: timestamp,
      updatedAt: timestamp,
      omittedMessageCount: 0,
      messages: [
        { role: "user" as const, text: "Fix it", createdAt: timestamp },
        { role: "assistant" as const, text: "Fixed", createdAt: timestamp },
      ],
    },
    worktree: null as { path: string; branch: string | null } | null,
  } satisfies AgentSessionScanner.AgentSessionRecentThread;
}

const PI_MODEL_SELECTION = { instanceId: ProviderInstanceId.make("pi"), model: "default" };

// Pi threads are owned by their session file path, not the session UUID.
const nativeId = ({ source }: ReturnType<typeof candidate>) =>
  source.provider === "pi" ? source.filePath : source.providerSessionId;

function importId(source: ReturnType<typeof candidate>) {
  return ThreadId.make(
    `import:${source.source.providerInstanceId}:${source.source.providerSessionId}`,
  );
}

const seedOwner = Effect.fn(function* (
  source: ReturnType<typeof candidate>,
  lifecycle: "active" | "archived" | "deleted" = "active",
  historyOrigin?: OrchestrationV2AppThread["historyOrigin"],
) {
  const sink = yield* EventSink.EventSinkV2;
  const ids = yield* IdAllocator.IdAllocatorV2;
  const { providerInstanceId, providerSessionId, provider } = source.source;
  const nativeThreadId = nativeId(source);
  const threadId = ThreadId.make(`owner:${providerInstanceId}:${providerSessionId}`);
  const driver = ProviderDriverKind.make(provider);
  const providerThread: OrchestrationV2ProviderThread = {
    id: ids.derive.providerThread({ driver, nativeThreadId }),
    driver,
    providerInstanceId,
    providerSessionId: null,
    appThreadId: threadId,
    ownerNodeId: null,
    nativeThreadRef: { driver, nativeId: nativeThreadId, strength: "strong" },
    nativeConversationHeadRef: null,
    status: "idle",
    firstRunOrdinal: 1,
    lastRunOrdinal: 1,
    handoffIds: [],
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
  };
  const thread: OrchestrationV2AppThread = {
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId,
    title: "Native thread",
    providerInstanceId,
    modelSelection: { instanceId: providerInstanceId, model: source.thread.model },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: providerThread.id,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: lifecycle === "archived" ? now : null,
    deletedAt: lifecycle === "deleted" ? now : null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    ...(historyOrigin === undefined ? {} : { historyOrigin }),
  };
  yield* sink.write({
    events: [
      {
        id: EventId.make(`${threadId}:created`),
        type: "thread.created",
        threadId,
        occurredAt: now,
        payload: thread,
      },
      {
        id: EventId.make(`${threadId}:provider`),
        type: "provider-thread.updated",
        threadId,
        occurredAt: now,
        payload: providerThread,
      },
    ],
  });
  return threadId;
});

const makeSnapshotRuntime = (
  input: ProviderAdapter.ProviderAdapterOpenSessionInput,
  readThreadSnapshot: ProviderAdapter.ProviderAdapterSessionRuntime["readThreadSnapshot"],
  canReadThreadSnapshot = true,
): ProviderAdapter.ProviderAdapterSessionRuntime => ({
  instanceId: CODEX_MODEL_SELECTION.instanceId,
  driver: ProviderDriverKind.make("codex"),
  providerSessionId: input.providerSessionId,
  providerSession: {
    id: input.providerSessionId,
    driver: ProviderDriverKind.make("codex"),
    providerInstanceId: CODEX_MODEL_SELECTION.instanceId,
    status: "ready",
    cwd: input.runtimePolicy.cwd ?? "/workspace/project",
    model: CODEX_MODEL_SELECTION.model,
    capabilities: {
      ...CodexProviderCapabilities,
      threads: { ...CodexProviderCapabilities.threads, canReadThreadSnapshot },
    },
    createdAt: now,
    updatedAt: now,
    lastError: null,
  },
  events: Stream.empty,
  ensureThread: () => Effect.die("unused in AgentSessionImporter tests"),
  resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
  startTurn: () => Effect.die("unused in AgentSessionImporter tests"),
  steerTurn: () => Effect.die("unused in AgentSessionImporter tests"),
  interruptTurn: () => Effect.die("unused in AgentSessionImporter tests"),
  respondToRuntimeRequest: () => Effect.die("unused in AgentSessionImporter tests"),
  readThreadSnapshot,
  rollbackThread: () => Effect.die("unused in AgentSessionImporter tests"),
  forkThread: () => Effect.die("unused in AgentSessionImporter tests"),
});

const makeSnapshotAdapter = (
  openSession: ProviderAdapter.ProviderAdapter["Service"]["openSession"],
): ProviderAdapter.ProviderAdapter["Service"] => ({
  instanceId: CODEX_MODEL_SELECTION.instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession,
});

const makeImporter = Effect.fn(function* (
  candidates: ReadonlyArray<AgentSessionScanner.AgentSessionRecentThread>,
  beforeTransaction: Effect.Effect<void> = Effect.void,
  getAdapter?: ProviderAdapterRegistry.ProviderAdapterRegistryV2Shape["get"],
  threadCommands?: ThreadCommandExecutor.ThreadCommandExecutor["Service"],
  settings: Layer.Layer<
    ServerSettings.ServerSettingsService,
    ServerSettingsError
  > = ServerSettings.layerTest(),
  readNativeHistory: AgentSessionScanner.AgentSessionScanner["Service"]["readNativeHistory"] = () =>
    Effect.succeed(null),
) {
  const sql = yield* SqlClient.SqlClient;
  const events = yield* EventStore.EventStoreV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const published: Array<ApplicationStoredEvent> = [];
  const layerDatabase = Layer.succeed(SqlClient.SqlClient, sql);
  const layerNode = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
  const layerWorkspacePaths = WorkspacePaths.layer.pipe(Layer.provide(NodeServices.layer));
  const layerConfig = ServerConfig.layerTest("/workspace/project", {
    prefix: "t3-agent-importer-",
  }).pipe(Layer.provide(layerNode));
  const layerProjectStore = ProjectStore.layer.pipe(Layer.provide(layerDatabase));
  const layerSeedProject = Layer.effectDiscard(
    Effect.gen(function* () {
      const store = yield* ProjectStore.ProjectStoreV2;
      yield* store.apply({
        type: "project.created",
        eventId: EventId.make(`seed:project:${projectId}`),
        sequence: 1,
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt: timestamp,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        payload: {
          projectId,
          title: "Project",
          workspaceRoot: "/workspace/project",
          defaultModelSelection: null,
          scripts: [],
          createdAt: timestamp,
          updatedAt: timestamp,
        },
      });
    }),
  ).pipe(Layer.provide(layerProjectStore));
  const baseSinkLayer = Layer.fresh(EventSink.layerFromStores).pipe(
    Layer.provide(
      Layer.mergeAll(
        layerDatabase,
        layerProjectStore,
        CommandReceiptStore.layer.pipe(
          Layer.provide(NodeCrypto.layerDigest),
          Layer.provide(layerDatabase),
        ),
        EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
        TurnItemPositionStore.layer.pipe(Layer.provide(layerDatabase)),
        ThreadViewers.layer,
        Layer.succeed(ProjectionStore.ProjectionStoreV2, projections),
        Layer.succeed(EventStore.EventStoreV2, {
          ...events,
          publishCommitted: (batch) =>
            events.publishCommitted(batch).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  published.push(...batch);
                }),
              ),
            ),
        }),
      ),
    ),
  );
  const sinkLayer = Layer.effect(
    EventSink.EventSinkV2,
    Effect.map(EventSink.EventSinkV2, (sink) => ({
      ...sink,
      write: (input) => beforeTransaction.pipe(Effect.andThen(sink.write(input))),
    })),
  ).pipe(Layer.provide(baseSinkLayer));
  const layerProjectService = ProjectService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerProjectStore,
        layerSeedProject,
        Layer.succeed(ProjectionStore.ProjectionStoreV2, projections),
        baseSinkLayer,
        Layer.succeed(IdAllocator.IdAllocatorV2, yield* IdAllocator.IdAllocatorV2),
        LegacyV1ThreadImporter.layer.pipe(Layer.provide(baseSinkLayer)),
        layerConfig,
        settings,
        ProjectEnrichmentService.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(RepositoryIdentityResolver.RepositoryIdentityResolver, {
                resolve: () => Effect.succeed(null),
              }),
              ProjectFaviconResolver.layer.pipe(
                Layer.provide(
                  Layer.mergeAll(
                    layerWorkspacePaths,
                    T3ProjectFileLoader.layer.pipe(Layer.provide(NodeServices.layer)),
                    NodeServices.layer,
                  ),
                ),
              ),
            ),
          ),
        ),
      ).pipe(
        Layer.provideMerge(layerDatabase),
        Layer.provideMerge(layerWorkspacePaths),
        Layer.provideMerge(layerNode),
      ),
    ),
  );
  const layerAdapterRegistry =
    getAdapter === undefined
      ? ProviderAdapterRegistry.layerFromAdapters([])
      : Layer.succeed(
          ProviderAdapterRegistry.ProviderAdapterRegistryV2,
          ProviderAdapterRegistry.ProviderAdapterRegistryV2.of({
            get: getAdapter,
            list: () => Effect.succeed([]),
          }),
        );
  const layerOrchestrator = ProviderReplayHarness.layerWithRegistry(
    { name: "agent-session-importer" },
    layerAdapterRegistry,
    { databaseLayer: layerDatabase, runEffectWorker: false },
  );
  const context = yield* Layer.build(
    AgentSessionImporter.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          layerOrchestrator,
          layerProjectService,
          layerAdapterRegistry,
          sinkLayer,
          settings,
          layerConfig,
          Layer.succeed(IdAllocator.IdAllocatorV2, yield* IdAllocator.IdAllocatorV2),
          Layer.succeed(
            ProjectionMaintenance.ProjectionMaintenanceV2,
            yield* ProjectionMaintenance.ProjectionMaintenanceV2,
          ),
          Layer.succeed(
            ProviderSessionRuntime.ProviderSessionRuntimeRepository,
            yield* ProviderSessionRuntime.ProviderSessionRuntimeRepository,
          ),
          Layer.succeed(
            AgentSessionScanner.AgentSessionScanner,
            AgentSessionScanner.AgentSessionScanner.of({
              scan: Effect.succeed({ candidates: [], scannedAt: timestamp }),
              scanPeriod: () => Effect.succeed({ candidates: [], scannedAt: timestamp }),
              readNativeHistory,
              readNativeSession: () => Effect.succeed(null),
              recentThreads: (_root, _completed, options) =>
                Stream.unwrap(
                  (options?.onTotal(candidates.length) ?? Effect.void).pipe(
                    Effect.as(Stream.fromIterable(candidates)),
                  ),
                ),
            }),
          ),
          Layer.succeed(
            ThreadCommandExecutor.ThreadCommandExecutor,
            threadCommands ?? (yield* ThreadCommandExecutor.make),
          ),
        ),
      ),
    ),
  );
  const importer = Context.get(context, AgentSessionImporter.AgentSessionImporter);
  return {
    run: importer.importRecentAgentThreads({ projectId }),
    importPeriod: importer.importPeriod({ projectId, days: null }),
    importWebChats: importer.importWebChats,
    findWebChats: importer.findWebChats,
    importNativeHistory: importer.importNativeHistory,
    repairNativeExec: importer.repairNativeExec,
    published,
  };
});

const runtimeOf = Effect.fn(function* (threadId: ThreadId) {
  const runtimes = yield* ProviderSessionRuntime.ProviderSessionRuntimeRepository;
  return (yield* runtimes.list()).find((runtime) => runtime.threadId === threadId);
});

it.effect(
  "ignores owned sessions, including archived and deleted threads, but imports other instances and unowned sessions",
  () =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const events = yield* EventStore.EventStoreV2;
      const active = candidate(CODEX_MODEL_SELECTION, "active");
      const archived = candidate(
        CLAUDE_MODEL_SELECTION,
        "020e7f00-dce6-406b-8ec6-ed90498945d6",
        "claudeAgent",
      );
      const deleted = candidate(CODEX_MODEL_SELECTION, "deleted");
      const ownedPi = candidate(PI_MODEL_SELECTION, "owned-pi", "pi");
      const owners = [
        yield* seedOwner(active),
        yield* seedOwner(archived, "archived"),
        yield* seedOwner(deleted, "deleted"),
        yield* seedOwner(ownedPi),
      ];
      const before = yield* Effect.forEach(owners, (id) =>
        projections.getThreadRecords(id, ["providerThreads"]),
      );
      const otherInstance = candidate(
        { ...CLAUDE_MODEL_SELECTION, instanceId: ProviderInstanceId.make("claude-other") },
        archived.source.providerSessionId,
        "claudeAgent",
      );
      const unowned = candidate(CODEX_MODEL_SELECTION, "unowned");
      unowned.thread.omittedMessageCount = 1;
      unowned.worktree = { path: "/workspace/project/.claude/worktrees/feat ", branch: "feat" };
      const unownedPi = candidate(PI_MODEL_SELECTION, "unowned-pi", "pi");
      const importer = yield* makeImporter([
        active,
        archived,
        deleted,
        ownedPi,
        otherInstance,
        unowned,
        unownedPi,
      ]);

      expect(yield* importer.run).toEqual({ importedCount: 3, skippedCount: 0 });
      for (const source of [active, archived, deleted, ownedPi]) {
        const threadId = importId(source);
        expect(yield* Effect.option(projections.getThread(threadId))).toEqual(Option.none());
        expect(yield* events.read({ threadId }).pipe(Stream.runCollect)).toEqual([]);
        expect(yield* runtimeOf(threadId)).toBeUndefined();
      }
      expect(
        yield* Effect.forEach(owners, (id) =>
          projections.getThreadRecords(id, ["providerThreads"]),
        ),
      ).toEqual(before);
      expect(
        new Set(
          importer.published.flatMap((stored) =>
            "event" in stored ? [stored.event.threadId] : [],
          ),
        ),
      ).toEqual(new Set([importId(otherInstance), importId(unowned), importId(unownedPi)]));
      for (const source of [otherInstance, unowned, unownedPi]) {
        const threadId = importId(source);
        const records = yield* projections.getThreadRecords(threadId, [
          "messages",
          "turnItems",
          "providerThreads",
        ]);
        expect(records.messages.map((message) => message.text)).toEqual(["Fix it", "Fixed"]);
        const notices = records.turnItems.filter((item) => item.type === "system_notice");
        expect(records.turnItems[0]).toBe(notices[0]);
        const from = { claudeAgent: "Claude Code", codex: "Codex", pi: "Pi" }[
          source.source.provider
        ];
        const missing =
          source === unowned ? "1 earlier message was not imported" : "The original is unchanged.";
        expect(notices).toMatchObject([
          { ordinal: 1, runId: null, message: expect.stringContaining(`Imported from ${from}. `) },
        ]);
        expect(notices).toMatchObject([{ message: expect.stringContaining(missing) }]);
        expect(records.thread.historyOrigin).toBe("v1_import");
        expect(records.thread.worktreePath).toBe(source.worktree?.path ?? null);
        expect(records.thread.branch).toBe(source.worktree?.branch ?? null);
        expect(records.thread.activeProviderThreadId).toBe(records.providerThreads[0]?.id);
        expect(records.providerThreads[0]?.nativeThreadRef?.nativeId).toBe(nativeId(source));
        expect(yield* runtimeOf(threadId)).toMatchObject({
          providerInstanceId: source.source.providerInstanceId,
          resumeCursor:
            source.source.provider === "claudeAgent"
              ? { threadId, resume: source.source.providerSessionId }
              : { threadId: nativeId(source) },
          runtimePayload: {
            cwd: source.worktree?.path ?? "/workspace/project",
            importedTranscripts: [source.source],
          },
        });
      }
    }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect(
  "retries failed commits and runtime persistence without replaying committed history",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const events = yield* EventStore.EventStoreV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const runtimes = yield* ProviderSessionRuntime.ProviderSessionRuntimeRepository;
      const source = candidate(CODEX_MODEL_SELECTION, "retry");
      const threadId = importId(source);
      const importer = yield* makeImporter([source]);
      yield* sql`CREATE TEMP TRIGGER fail_import BEFORE INSERT ON orchestration_events WHEN NEW.event_type = 'message.updated' BEGIN SELECT RAISE(ABORT, 'test publication failure'); END`;
      expect(yield* importer.run).toEqual({ importedCount: 0, skippedCount: 1 });
      expect(yield* events.read({ threadId }).pipe(Stream.runCollect)).toEqual([]);
      expect(yield* Effect.option(projections.getThread(threadId))).toEqual(Option.none());
      expect(yield* runtimes.list()).toEqual([]);
      expect(importer.published).toEqual([]);
      yield* sql`DROP TRIGGER fail_import`;

      yield* sql`CREATE TEMP TRIGGER fail_runtime BEFORE INSERT ON provider_session_runtime BEGIN SELECT RAISE(ABORT, 'test runtime failure'); END`;
      expect(yield* importer.run).toEqual({ importedCount: 0, skippedCount: 1 });
      const committed = yield* events.read({ threadId }).pipe(Stream.runCollect);
      expect(committed).toHaveLength(7);
      expect(importer.published).toHaveLength(7);
      expect(yield* runtimes.list()).toEqual([]);
      yield* sql`DROP TRIGGER fail_runtime`;

      expect(yield* importer.run).toEqual({ importedCount: 0, skippedCount: 0 });
      expect(yield* importer.run).toEqual({ importedCount: 0, skippedCount: 0 });
      expect(yield* events.read({ threadId }).pipe(Stream.runCollect)).toEqual(committed);
      expect(importer.published).toHaveLength(7);
      expect(
        (yield* projections.getThreadRecords(threadId, ["messages"])).messages.map(
          (message) => message.text,
        ),
      ).toEqual(["Fix it", "Fixed"]);
      expect(yield* runtimeOf(threadId)).toMatchObject({
        providerInstanceId: source.source.providerInstanceId,
        resumeCursor: { threadId: source.source.providerSessionId },
        runtimePayload: { importedTranscripts: [source.source] },
      });
    }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("counts only new threads when re-importing cached and recovered transcripts", () =>
  Effect.gen(function* () {
    const events = yield* EventStore.EventStoreV2;
    const cached = candidate(
      CLAUDE_MODEL_SELECTION,
      "020e7f00-dce6-406b-8ec6-ed90498945d6",
      "claudeAgent",
    );
    const recovered = candidate(CODEX_MODEL_SELECTION, "recovered");
    const initial = yield* makeImporter([cached, recovered]);
    expect(yield* initial.run).toEqual({ importedCount: 2, skippedCount: 0 });
    const before = yield* events.read({ threadId: importId(recovered) }).pipe(Stream.runCollect);
    // The file changed on disk but still holds the imported messages.
    recovered.source.size += 100;
    recovered.source.mtimeMs += 1;
    const duplicate = { ...recovered.source, filePath: "/tmp/duplicate.jsonl" };
    const fresh = candidate(CODEX_MODEL_SELECTION, "fresh");
    const repeated = yield* makeImporter([
      { _tag: "AlreadyImported", source: cached.source },
      recovered,
      { _tag: "Duplicate", source: duplicate },
      fresh,
      { _tag: "Skipped", reason: "limit" },
    ]);

    expect(yield* repeated.run).toEqual({ importedCount: 1, skippedCount: 1 });
    expect(yield* events.read({ threadId: importId(recovered) }).pipe(Stream.runCollect)).toEqual(
      before,
    );
    expect(
      new Set(
        repeated.published.flatMap((stored) => ("event" in stored ? [stored.event.threadId] : [])),
      ),
    ).toEqual(new Set([importId(fresh)]));
    expect(yield* runtimeOf(importId(recovered))).toMatchObject({
      runtimePayload: { importedTranscripts: [recovered.source, duplicate] },
    });
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("re-import brings a continued transcript into an import thread with no runs", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const first = candidate(
      CLAUDE_MODEL_SELECTION,
      "7a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
      "claudeAgent",
    );
    first.thread.contextTokens = 100_000;
    const threadId = importId(first);
    yield* (yield* makeImporter([first])).run;
    const imported = yield* projections.getThreadRecords(threadId, ["runs", "providerThreads"]);
    expect(imported.runs).toEqual([]);
    expect(imported.providerThreads[0]?.contextUsage?.usedTokens).toBe(100_000);

    const continued = candidate(
      CLAUDE_MODEL_SELECTION,
      first.source.providerSessionId,
      "claudeAgent",
    );
    continued.source.size = 200;
    continued.source.mtimeMs = 3;
    continued.thread.contextTokens = 300_000;
    continued.thread.messages.push(
      { role: "user", text: "Continue in the terminal", createdAt: timestamp },
      { role: "assistant", text: "Continued in the terminal", createdAt: timestamp },
    );

    expect(yield* (yield* makeImporter([continued])).run).toMatchObject({ skippedCount: 0 });
    // The window a client opens the thread with.
    const { projection: reimported } = yield* projections.getThreadSnapshotWindow(threadId, {
      rowLimit: 10,
    });
    expect(reimported.messages.map((message) => message.text)).toEqual([
      "Fix it",
      "Fixed",
      "Continue in the terminal",
      "Continued in the terminal",
    ]);
    expect(reimported.providerThreads[0]?.contextUsage?.usedTokens).toBe(300_000);
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("re-import brings back a deleted import thread with its continued transcript", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const sink = yield* EventSink.EventSinkV2;
    const first = candidate(
      CLAUDE_MODEL_SELECTION,
      "8b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e",
      "claudeAgent",
    );
    const threadId = importId(first);
    yield* (yield* makeImporter([first])).run;
    const { thread } = yield* projections.getThreadRecords(threadId, []);
    yield* sink.write({
      events: [
        {
          id: EventId.make(`${threadId}:deleted`),
          type: "thread.deleted",
          threadId,
          providerInstanceId: thread.providerInstanceId,
          occurredAt: now,
          payload: { ...thread, deletedAt: now, updatedAt: now },
        },
      ],
    });
    const continued = candidate(
      CLAUDE_MODEL_SELECTION,
      first.source.providerSessionId,
      "claudeAgent",
    );
    continued.source.size = 200;
    continued.source.mtimeMs = 3;
    continued.thread.messages.push(
      { role: "user", text: "Continue in the terminal", createdAt: timestamp },
      { role: "assistant", text: "Continued in the terminal", createdAt: timestamp },
    );

    yield* (yield* makeImporter([continued])).run;
    const reimported = yield* projections.getThreadRecords(threadId, ["messages"]);
    expect({
      deletedAt: reimported.thread.deletedAt,
      messages: reimported.messages.map((message) => message.text),
    }).toEqual({
      deletedAt: null,
      messages: ["Fix it", "Fixed", "Continue in the terminal", "Continued in the terminal"],
    });
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("re-import brings back an import thread deleted with its previous project", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const sink = yield* EventSink.EventSinkV2;
    const source = candidate(
      CLAUDE_MODEL_SELECTION,
      "9c4d5e6f-7a8b-4c9d-8e1f-2a3b4c5d6e7f",
      "claudeAgent",
    );
    const threadId = importId(source);
    yield* (yield* makeImporter([source])).run;
    const { thread } = yield* projections.getThreadRecords(threadId, []);
    yield* sink.write({
      events: [
        {
          id: EventId.make(`${threadId}:deleted`),
          type: "thread.deleted",
          threadId,
          providerInstanceId: thread.providerInstanceId,
          occurredAt: now,
          payload: {
            ...thread,
            projectId: ProjectId.make("deleted-project"),
            deletedAt: now,
            updatedAt: now,
          },
        },
      ],
    });

    const result = yield* (yield* makeImporter([source])).run;
    const reimported = yield* projections.getThreadRecords(threadId, ["messages"]);
    expect({
      result,
      projectId: reimported.thread.projectId,
      deletedAt: reimported.thread.deletedAt,
      messages: reimported.messages.map((message) => message.text),
    }).toEqual({
      result: { importedCount: 1, skippedCount: 0 },
      projectId,
      deletedAt: null,
      messages: ["Fix it", "Fixed"],
    });
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

const startedRun = (thread: OrchestrationV2AppThread): OrchestrationV2DomainEvent => ({
  id: EventId.make(`${thread.id}:run`),
  type: "run.updated",
  threadId: thread.id,
  occurredAt: now,
  payload: {
    id: RunId.make(`${thread.id}:run`),
    threadId: thread.id,
    ordinal: 1,
    providerInstanceId: thread.providerInstanceId,
    modelSelection: thread.modelSelection,
    providerThreadId: null,
    userMessageId: MessageId.make(`${thread.id}:prompt`),
    rootNodeId: null,
    activeAttemptId: null,
    status: "queued",
    requestedAt: now,
    startedAt: null,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
  },
});

it.effect("re-import leaves an import thread that has runs at its stored messages", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const sink = yield* EventSink.EventSinkV2;
    const first = candidate(CODEX_MODEL_SELECTION, "continued-in-t3");
    const threadId = importId(first);
    yield* (yield* makeImporter([first])).run;
    const { thread } = yield* projections.getThreadRecords(threadId, []);
    yield* sink.write({
      events: [startedRun(thread)],
    });
    const continued = candidate(CODEX_MODEL_SELECTION, first.source.providerSessionId);
    continued.source.size = 200;
    continued.source.mtimeMs = 3;
    continued.thread.messages.push(
      { role: "user", text: "Continue outside T3", createdAt: timestamp },
      { role: "assistant", text: "Native continuation", createdAt: timestamp },
    );

    expect(yield* (yield* makeImporter([continued])).run).toMatchObject({ skippedCount: 1 });
    expect(
      (yield* projections.getThreadRecords(threadId, ["messages"])).messages.map(
        (message) => message.text,
      ),
    ).toEqual(["Fix it", "Fixed"]);

    // A turn run here, then a transcript window that no longer reaches back to "Fixed".
    const turn = [
      { role: "user" as const, text: "Continue here", createdAt: timestamp },
      { role: "assistant" as const, text: "Continued here", createdAt: timestamp },
    ];
    yield* sink.write({
      events: turn.flatMap((message, index) =>
        ImportedHistory.importedMessageEvents({
          prefix: "turn",
          threadId,
          index: index + 2,
          message,
        }),
      ),
    });
    const windowed = candidate(CODEX_MODEL_SELECTION, first.source.providerSessionId);
    windowed.source.size = 300;
    windowed.source.mtimeMs = 4;
    windowed.thread.messages.splice(1, 1, ...turn);

    expect(yield* (yield* makeImporter([windowed])).run).toEqual({
      importedCount: 0,
      skippedCount: 0,
    });
    expect(
      (yield* projections.getThreadRecords(threadId, ["messages"])).messages.map(
        (message) => message.text,
      ),
    ).toEqual(["Fix it", "Fixed", "Continue here", "Continued here"]);
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("repairs imported Exec rows in place when the recording becomes available", () =>
  Effect.gen(function* () {
    const threadId = yield* seedOwner(candidate(CODEX_MODEL_SELECTION, "native-exec"));
    const sink = yield* EventSink.EventSinkV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const prefix = "native-return:fixture";
    const entries: ImportedHistory.ImportedHistoryEntry[] = [
      { role: "user", text: "Fix the build", createdAt: timestamp },
      {
        type: "dynamic_tool",
        toolName: "exec",
        input: "text(await tools.exec_command())",
        createdAt: timestamp,
      },
      { role: "assistant", text: "Done", createdAt: timestamp },
    ];
    yield* sink.write({
      events: entries.flatMap((message, index) =>
        ImportedHistory.importedMessageEvents({ prefix, threadId, index, message }),
      ),
    });
    const read = () => projections.getThreadRecords(threadId, ["turnItems"]);
    const before = (yield* read()).turnItems;
    let available = false;
    const replacesExec = {
      callId: "call-A",
      output: undefined,
      createdAt: timestamp,
      input: "text(await tools.exec_command())",
    };
    const importer = yield* makeImporter([], Effect.void, undefined, undefined, undefined, () =>
      Effect.succeed(
        available
          ? [
              {
                type: "command_execution",
                input: "pwd",
                output: "/workspace\n",
                exitCode: 0,
                createdAt: timestamp,
                replacesExec,
              },
              {
                type: "file_change",
                fileName: "README.md",
                diffStr: "@@\n-old\n+new",
                createdAt: timestamp,
                replacesExec,
              },
            ]
          : null,
      ),
    );
    yield* importer.repairNativeExec(threadId);
    expect((yield* read()).turnItems).toEqual(before);
    available = true;
    yield* importer.repairNativeExec(threadId);
    yield* importer.repairNativeExec(threadId);
    const { turnItems } = yield* read();
    expect(turnItems).toMatchObject([
      { type: "user_message", id: before[0]?.id },
      { type: "command_execution", id: before[1]?.id, ordinal: before[1]?.ordinal, input: "pwd" },
      { type: "file_change", ordinal: before[1]?.ordinal, fileName: "README.md" },
      { type: "assistant_message", id: before[2]?.id, ordinal: before[2]?.ordinal },
    ]);
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect(
  "copies native session history into the imported thread once, retrying a failed read",
  () =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const source = candidate(CODEX_MODEL_SELECTION, "native-history");
      const threadId = yield* seedOwner(source);
      const resolved: Array<ProviderInstanceId> = [];
      const opened: Array<ProviderAdapter.ProviderAdapterOpenSessionInput> = [];
      let closed = false;
      let failRead = true;
      const replayed = (role: "user" | "assistant", text: string) => ({
        createdBy: role === "user" ? ("user" as const) : ("agent" as const),
        creationSource: "provider" as const,
        id: MessageId.make(`replayed:${text}`),
        threadId,
        runId: null,
        nodeId: null,
        role,
        text,
        attachments: [],
        streaming: false,
        createdAt: now,
        updatedAt: now,
      });
      const adapter = makeSnapshotAdapter((input) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            opened.push(input);
            return makeSnapshotRuntime(input, ({ providerThread }) =>
              failRead
                ? Effect.fail(
                    new ProviderAdapter.ProviderAdapterReadThreadSnapshotError({
                      driver: providerThread.driver,
                      providerThreadId: providerThread.id,
                    }),
                  )
                : Effect.succeed({
                    providerThread,
                    providerTurns: [],
                    runtimeRequests: [],
                    reasoningMessageIds: [MessageId.make("replayed:Check the build log")],
                    messages: [
                      replayed("user", "Fix the build"),
                      replayed("assistant", "Check the build log"),
                      replayed("assistant", "Fixed it"),
                      replayed("assistant", " "),
                    ],
                  }),
            );
          }),
          () =>
            Effect.sync(() => {
              closed = true;
            }),
        ),
      );
      const importer = yield* makeImporter([], Effect.void, (instanceId) =>
        Effect.sync(() => {
          resolved.push(instanceId);
          return adapter;
        }),
      );

      const importHistory = importer.importNativeHistory({
        threadId,
        workspaceRoot: "/workspace/project",
      });

      expect((yield* Effect.flip(importHistory))._tag).toBe(
        "ProviderAdapterReadThreadSnapshotError",
      );
      expect(closed).toBe(true);
      expect(
        (yield* projections.getThreadRecords(threadId, [])).thread.historyOrigin,
      ).toBeUndefined();

      failRead = false;
      expect(yield* importHistory).toBe(3);
      expect(resolved).toEqual([
        CODEX_MODEL_SELECTION.instanceId,
        CODEX_MODEL_SELECTION.instanceId,
      ]);
      expect(opened[1]).toMatchObject({
        threadId,
        initialNativeThreadId: source.source.providerSessionId,
        requireExistingSession: true,
        runtimePolicy: { cwd: "/workspace/project" },
      });
      // Forks keep run-less history only for this origin.
      expect((yield* projections.getThreadRecords(threadId, [])).thread.historyOrigin).toBe(
        "v1_import",
      );
      expect(yield* importHistory).toBe(0);
      expect(opened).toHaveLength(2);
      const page = yield* projections.getTimelinePage(threadId, { view: "activity", limit: 10 });
      expect(
        page.items.map(({ item }) => [
          item.type,
          item.runId,
          "text" in item ? item.text : undefined,
        ]),
      ).toEqual([
        ["user_message", null, "Fix the build"],
        ["reasoning", null, "Check the build log"],
        ["assistant_message", null, "Fixed it"],
      ]);
    }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("repairs imported Codex context without replacing the surrounding messages", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = yield* seedOwner(candidate(CODEX_MODEL_SELECTION, "native-context"));
    const importer = yield* makeImporter([]);
    const setup = "# AGENTS.md instructions\n<INSTRUCTIONS>Run project setup</INSTRUCTIONS>";
    const request = "Explain AGENTS.md instructions.";
    const input = { threadId, workspaceRoot: "/workspace/project", preferRecord: true };
    yield* importer.importNativeHistory({
      ...input,
      recorded: {
        entries: [
          { role: "user", text: setup, createdAt: timestamp },
          { role: "user", text: setup + "\n" + request, createdAt: timestamp },
          { role: "assistant", text: "Here is the explanation.", createdAt: timestamp },
        ],
      },
    });
    const before = yield* projections.getThreadRecords(threadId, ["messages"]);
    yield* importer.importNativeHistory(input);
    yield* importer.importNativeHistory(input);
    const after = yield* projections.getThreadRecords(threadId, ["messages", "turnItems"]);
    expect(after.messages.map(({ id, text }) => [id, text])).toEqual([
      [before.messages[1]?.id, request],
      [before.messages[2]?.id, "Here is the explanation."],
    ]);
    expect(after.turnItems.flatMap((item) => ("text" in item ? [item.text] : []))).toEqual([
      request,
      "Here is the explanation.",
    ]);
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("only marks empty native history as imported when the agent can replay it", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = yield* seedOwner(
      candidate(CODEX_MODEL_SELECTION, "resume-only"),
      "active",
      "native_pending",
    );
    let canReplay = false;
    const adapter = makeSnapshotAdapter((input) =>
      Effect.succeed(
        makeSnapshotRuntime(
          input,
          ({ providerThread }) =>
            Effect.succeed({
              providerThread,
              providerTurns: [],
              runtimeRequests: [],
              messages: [],
            }),
          canReplay,
        ),
      ),
    );
    const importer = yield* makeImporter([], Effect.void, () => Effect.succeed(adapter));
    const importHistory = importer.importNativeHistory({
      threadId,
      workspaceRoot: "/workspace/project",
    });

    expect((yield* Effect.flip(importHistory))._tag).toBe("NativeHistoryUnsupportedError");
    expect(
      (yield* projections.getThreadRecords(threadId, [])).thread.historyOrigin,
    ).toBeUndefined();

    canReplay = true;
    expect(yield* importHistory).toBe(0);
    expect((yield* projections.getThreadRecords(threadId, [])).thread.historyOrigin).toBe(
      "v1_import",
    );
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("releases the ACP import lock when a native session never answers", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const coordinator = yield* AcpRegistryRuntimeCoordinator.AcpRegistryRuntimeCoordinator;
    const threadId = yield* seedOwner(candidate(CODEX_MODEL_SELECTION, "native-history-hang"));
    const opened = yield* Deferred.make<void>();
    let closed = false;
    // An agent that only resumes sessions and never answers its first session/resume.
    const adapter = makeSnapshotAdapter((input) =>
      Effect.suspend(() => {
        if (!closed) {
          return Effect.addFinalizer(() =>
            Effect.sync(() => {
              closed = true;
            }),
          ).pipe(Effect.andThen(Deferred.succeed(opened, undefined)), Effect.andThen(Effect.never));
        }
        return Effect.succeed(
          makeSnapshotRuntime(input, ({ providerThread }) =>
            Effect.succeed({
              providerThread,
              providerTurns: [],
              runtimeRequests: [],
              messages: [
                {
                  createdBy: "user",
                  creationSource: "provider",
                  id: MessageId.make("replayed:hang"),
                  threadId,
                  runId: null,
                  nodeId: null,
                  role: "user",
                  text: "Fix the build",
                  attachments: [],
                  streaming: false,
                  createdAt: now,
                  updatedAt: now,
                },
              ],
            }),
          ),
        );
      }),
    );
    const importer = yield* makeImporter([], Effect.void, () => Effect.succeed(adapter));
    const importHistory = coordinator.withSessionMutation(
      importer.importNativeHistory({ threadId, workspaceRoot: "/workspace/project" }),
    );

    const importing = yield* importHistory.pipe(Effect.flip, Effect.forkChild);
    yield* Deferred.await(opened);
    expect(yield* listMemoryWork).toMatchObject([{ holder: "chat-import" }]);
    // Any other ACP import or delete waits for the same lock.
    const next = yield* coordinator
      .withSessionMutation(Effect.succeed("next"))
      .pipe(Effect.forkChild);
    yield* TestClock.adjust("2 minutes");

    expect((yield* Fiber.join(importing))._tag).toBe("TimeoutError");
    expect(closed).toBe(true);
    expect(yield* Fiber.join(next)).toBe("next");
    expect(
      (yield* projections.getThreadRecords(threadId, [])).thread.historyOrigin,
    ).toBeUndefined();
    expect(yield* importHistory).toBe(1);
    expect((yield* projections.getThreadRecords(threadId, [])).thread.historyOrigin).toBe(
      "v1_import",
    );
  }).pipe(
    Effect.scoped,
    Effect.provide(Layer.merge(persistence, AcpRegistryRuntimeCoordinator.layer)),
  ),
);

/**
 * Runs a thread command that read the thread before the history load ended and
 * writes once the importer is about to commit, as an unserialized write would.
 */
const importDuringCommand = Effect.fn(function* (
  name: string,
  command: (thread: OrchestrationV2AppThread) => ReadonlyArray<OrchestrationV2DomainEvent>,
) {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const sink = yield* EventSink.EventSinkV2;
  const threadId = yield* seedOwner(candidate(CODEX_MODEL_SELECTION, name));
  const lock = yield* ThreadCommandExecutor.make;
  const loaded = yield* Deferred.make<void>();
  const importerCommitting = yield* Deferred.make<void>();
  const commandWritten = yield* Deferred.make<void>();
  const committing = Deferred.succeed(importerCommitting, undefined);
  const adapter = makeSnapshotAdapter((input) =>
    Effect.succeed(
      makeSnapshotRuntime(input, ({ providerThread }) =>
        Deferred.await(loaded).pipe(
          Effect.as({
            providerThread,
            providerTurns: [],
            runtimeRequests: [],
            messages: [
              {
                createdBy: "user" as const,
                creationSource: "provider" as const,
                id: MessageId.make(`replayed:${name}`),
                threadId,
                runId: null,
                nodeId: null,
                role: "user" as const,
                text: "Fix the build",
                attachments: [],
                streaming: false,
                createdAt: now,
                updatedAt: now,
              },
            ],
          }),
        ),
      ),
    ),
  );
  const importer = yield* makeImporter(
    [],
    committing.pipe(Effect.andThen(Deferred.await(commandWritten))),
    () => Effect.succeed(adapter),
    {
      ...lock,
      withLock: (key, effect) => committing.pipe(Effect.andThen(lock.withLock(key, effect))),
    },
  );
  const commanding = yield* Effect.forkScoped(
    lock.withLock(
      threadId,
      Effect.gen(function* () {
        const { thread } = yield* projections.getThreadRecords(threadId, []);
        yield* Deferred.succeed(loaded, undefined);
        yield* Deferred.await(importerCommitting);
        yield* sink.write({ events: command(thread) });
        yield* Deferred.succeed(commandWritten, undefined);
      }),
    ),
  );
  const imported = yield* importer.importNativeHistory({
    threadId,
    workspaceRoot: "/workspace/project",
  });
  yield* Fiber.join(commanding);
  const records = yield* projections.getThreadRecords(threadId, ["runs"]);
  const page = yield* projections.getTimelinePage(threadId, { view: "messages", limit: 10 });
  return { imported, thread: records.thread, runs: records.runs, items: page.items };
});

it.effect("skips the native history when a run starts while it loads", () =>
  Effect.gen(function* () {
    const result = yield* importDuringCommand("run-during-load", (thread) => [
      {
        id: EventId.make(`${thread.id}:run`),
        type: "run.updated",
        threadId: thread.id,
        occurredAt: now,
        payload: {
          id: RunId.make(`${thread.id}:run`),
          threadId: thread.id,
          ordinal: 1,
          providerInstanceId: thread.providerInstanceId,
          modelSelection: thread.modelSelection,
          providerThreadId: null,
          userMessageId: MessageId.make(`${thread.id}:prompt`),
          rootNodeId: null,
          activeAttemptId: null,
          status: "queued",
          requestedAt: now,
          startedAt: null,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
        },
      },
    ]);
    expect(result.imported).toBe(0);
    expect(result.runs).toHaveLength(1);
    expect(result.thread.historyOrigin).toBeUndefined();
    expect(result.items).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("skips the native history when the thread is deleted while it loads", () =>
  Effect.gen(function* () {
    const result = yield* importDuringCommand("deleted-during-load", (thread) => [
      {
        id: EventId.make(`${thread.id}:deleted`),
        type: "thread.deleted",
        threadId: thread.id,
        occurredAt: now,
        payload: { ...thread, deletedAt: now, updatedAt: now },
      },
    ]);
    expect(result.imported).toBe(0);
    expect(result.thread.deletedAt).toEqual(now);
    expect(result.thread.historyOrigin).toBeUndefined();
    expect(result.items).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect.each([
  { defaultMode: "full-access", ceiling: undefined, expected: "full-access" },
  { defaultMode: "approval-required", ceiling: undefined, expected: "approval-required" },
  { defaultMode: "full-access", ceiling: "auto-accept-edits", expected: "auto-accept-edits" },
] as const)(
  "imports in $expected with project defaults and policy",
  ({ defaultMode, ceiling, expected }) =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const source = candidate(CODEX_MODEL_SELECTION, "access");
      const threadId = importId(source);
      const importer = yield* makeImporter(
        [source],
        Effect.void,
        undefined,
        undefined,
        ServerSettings.layerTest(
          { defaultRuntimeMode: defaultMode },
          ceiling === undefined
            ? undefined
            : {
                organization: "Example Corp",
                lockedSettings: [],
                limits: { maxRuntimeMode: ceiling },
              },
        ),
      );
      expect(yield* importer.run).toEqual({ importedCount: 1, skippedCount: 0 });
      expect((yield* projections.getThread(threadId)).runtimeMode).toBe(expected);
      expect((yield* runtimeOf(threadId))?.runtimeMode).toBe(expected);
    }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("reports progress per session, and a stop keeps the finished ones", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const sessions = ["one", "two", "three"].map((id) => candidate(CODEX_MODEL_SELECTION, id));
    const importer = yield* makeImporter(sessions);

    yield* importer.importPeriod.pipe(
      Stream.takeUntil(({ importedCount }) => importedCount === 1),
      Stream.runDrain,
    );
    expect(Option.isSome(yield* Effect.option(projections.getThread(importId(sessions[0]!))))).toBe(
      true,
    );

    const progress = Array.from(yield* Stream.runCollect(importer.importPeriod));
    expect(progress[0]).toEqual({
      total: 3,
      done: 0,
      importedCount: 0,
      continuedCount: 0,
      skippedCount: 0,
    });
    expect(progress.at(-1)).toMatchObject({ total: 3, done: 3, skippedCount: 0 });
    for (const session of sessions) {
      expect(Option.isSome(yield* Effect.option(projections.getThread(importId(session))))).toBe(
        true,
      );
    }
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("counts a chat continued in Fox apart from the ones that failed", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const sink = yield* EventSink.EventSinkV2;
    const session = candidate(CODEX_MODEL_SELECTION, "continued");
    yield* (yield* makeImporter([session])).run;
    const { thread } = yield* projections.getThreadRecords(importId(session), []);
    yield* sink.write({ events: [startedRun(thread)] });
    session.source.size = 200;
    session.source.mtimeMs = 3;
    session.thread.messages.push({ role: "user", text: "Outside Fox", createdAt: timestamp });

    const progress = yield* Stream.runCollect((yield* makeImporter([session])).importPeriod);
    expect(progress.at(-1)).toMatchObject({ continuedCount: 1, skippedCount: 0 });
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

const webChat = (overrides: Partial<WebChat> = {}): WebChat => ({
  source: "chatgpt",
  id: "chat-1",
  title: "Bread recipe",
  createdAt: "2024-02-01T08:00:00.000Z",
  updatedAt: "2024-02-03T09:00:00.000Z",
  messages: [
    { role: "user", text: "How long do I bake it?", createdAt: "2024-02-01T08:00:00.000Z" },
    { role: "assistant", text: "Forty minutes.", createdAt: "2024-02-03T09:00:00.000Z" },
  ],
  omittedMessageCount: 0,
  omittedMedia: true,
  ...overrides,
});

it.effect("imports a web chat once with its title and dates, open to any agent", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const importer = yield* makeImporter([]);
    const chats = [
      webChat(),
      webChat({ id: "no-date", createdAt: "yesterday" }),
      webChat({ id: "empty", messages: [] }),
    ];

    expect(
      yield* importer.importWebChats({ projectId, chats, modelSelection: CLAUDE_MODEL_SELECTION }),
    ).toEqual({
      importedCount: 1,
      newerCount: 0,
      updatedCount: 0,
      existingCount: 0,
      skippedCount: 2,
    });
    const threadId = ThreadId.make("import:web:chatgpt:chat-1");
    const { thread, messages, turnItems, runs } = yield* projections.getThreadRecords(threadId, [
      "messages",
      "turnItems",
      "runs",
    ]);
    expect(thread).toMatchObject({
      title: "Bread recipe",
      historyOrigin: "v1_import",
      activeProviderThreadId: null,
      modelSelection: CLAUDE_MODEL_SELECTION,
      settledOverride: "settled",
    });
    expect(DateTime.formatIso(thread.createdAt)).toBe("2024-02-01T08:00:00.000Z");
    expect(DateTime.formatIso(thread.updatedAt)).toBe("2024-02-03T09:00:00.000Z");
    expect(messages.map(({ role, text }) => [role, text])).toEqual([
      ["user", "How long do I bake it?"],
      ["assistant", "Forty minutes."],
    ]);
    expect(runs).toEqual([]);
    expect(turnItems[0]).toMatchObject({
      type: "system_notice",
      message:
        "Imported from ChatGPT. Images, files and voice were left out. The original is unchanged.",
    });

    expect(yield* importer.findWebChats({ chats })).toMatchObject({
      chats: [{ source: "chatgpt", id: "chat-1", threadId, projectId }],
    });

    importer.published.length = 0;
    expect(yield* importer.importWebChats({ projectId, chats: [webChat()] })).toEqual({
      importedCount: 0,
      newerCount: 0,
      updatedCount: 0,
      existingCount: 1,
      skippedCount: 0,
    });
    expect(importer.published).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("adds the messages a newer export holds and moves the chat to its new date", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const importer = yield* makeImporter([]);
    const first = webChat();
    yield* importer.importWebChats({ projectId, chats: [first] });
    const updatedAt = "2024-05-01T10:00:00.000Z";
    const newer = webChat({
      updatedAt,
      messages: [...first.messages, { role: "user", text: "And rye?", createdAt: updatedAt }],
    });
    expect(yield* importer.importWebChats({ projectId, chats: [newer] })).toMatchObject({
      updatedCount: 1,
      existingCount: 0,
    });
    // An older export afterwards takes nothing away.
    expect(yield* importer.importWebChats({ projectId, chats: [first] })).toMatchObject({
      existingCount: 1,
    });

    const { thread, messages } = yield* projections.getThreadRecords(
      ThreadId.make("import:web:chatgpt:chat-1"),
      ["messages"],
    );
    expect(messages.map(({ text }) => text)).toEqual([
      "How long do I bake it?",
      "Forty minutes.",
      "And rye?",
    ]);
    expect(DateTime.formatIso(thread.updatedAt)).toBe(updatedAt);
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("stops an import before the disk is full and keeps what is done", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const sessions = ["one", "two"].map((id) => candidate(CODEX_MODEL_SELECTION, id));
    const importer = yield* makeImporter(sessions);
    const reserve = IMPORT_FREE_SPACE_RESERVE_BYTES;
    const free = [reserve * 2, reserve];
    const diskWith = (read: () => number) =>
      Effect.provideService(FreeDiskBytes, () => Effect.sync(read));

    const progress: Array<AgentSessionImportProgress> = [];
    const failure = yield* importer.importPeriod.pipe(
      Stream.runForEach((value) => Effect.sync(() => progress.push(value))),
      Effect.flip,
      diskWith(() => free.shift() ?? 0),
    );
    expect(failure).toMatchObject({ _tag: "ImportDiskFullError", freeBytes: reserve });
    expect(progress.at(-1)).toMatchObject({ total: 2, done: 1, importedCount: 1 });

    const chats = [webChat()];
    expect(
      yield* importer.importWebChats({ projectId, chats }).pipe(
        Effect.flip,
        diskWith(() => reserve),
      ),
    ).toMatchObject({ _tag: "ImportDiskFullError" });
    expect(yield* importer.findWebChats({ chats }).pipe(diskWith(() => reserve))).toEqual({
      chats: [],
      freeBytes: reserve,
    });
    expect(Option.isNone(yield* Effect.option(projections.getThread(importId(sessions[1]!))))).toBe(
      true,
    );
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

const laterWebChat = (texts: ReadonlyArray<string>, updatedAt: string) =>
  webChat({
    updatedAt,
    messages: texts.map((text, index) => ({
      role: index % 2 === 0 ? "user" : "assistant",
      text,
      createdAt: index === 0 ? "2024-02-01T08:00:00.000Z" : updatedAt,
    })),
  });

it.effect("adds the newer version of a chat continued in Fox once, as a second chat", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const importer = yield* makeImporter([]);
    const threadId = ThreadId.make("import:web:chatgpt:chat-1");
    const secondId = ThreadId.make("import:web:chatgpt:chat-1:2");
    yield* importer.importWebChats({ projectId, chats: [webChat()] });
    const before = yield* projections.getThreadRecords(threadId, ["messages"]);
    yield* eventSink.write({ events: [startedRun(before.thread)] });

    // Exported again without a change on the website.
    expect(
      yield* importer.importWebChats({
        projectId,
        chats: [webChat({ updatedAt: "2024-03-01T00:00:00.000Z" })],
      }),
    ).toMatchObject({ existingCount: 1, newerCount: 0 });

    const newer = laterWebChat(
      ["How long do I bake it?", "Forty minutes.", "And rye?"],
      "2024-05-01T10:00:00.000Z",
    );
    expect(yield* importer.importWebChats({ projectId, chats: [newer] })).toEqual({
      importedCount: 0,
      newerCount: 1,
      updatedCount: 0,
      existingCount: 0,
      skippedCount: 0,
    });
    expect(yield* importer.importWebChats({ projectId, chats: [newer] })).toMatchObject({
      newerCount: 0,
      existingCount: 1,
    });
    const after = yield* projections.getThreadRecords(threadId, ["messages"]);
    expect(after.messages).toEqual(before.messages);
    expect(after.thread.title).toBe("Bread recipe");
    const second = yield* projections.getThreadRecords(secondId, ["messages", "turnItems"]);
    expect(second.thread.title).toBe("Bread recipe (newer version)");
    expect(second.messages).toHaveLength(3);
    expect(second.turnItems[0]).toMatchObject({
      message: expect.stringContaining("The chat you already had in Fox is unchanged."),
    });

    // The second chat was not continued, so it takes later messages itself.
    const newest = laterWebChat(
      ["How long do I bake it?", "Forty minutes.", "And rye?", "Fifty."],
      "2024-06-01T10:00:00.000Z",
    );
    expect(yield* importer.importWebChats({ projectId, chats: [newest] })).toMatchObject({
      newerCount: 0,
      updatedCount: 1,
    });
    expect((yield* projections.getThreadRecords(secondId, ["messages"])).messages).toHaveLength(4);
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("adds a newer, shorter branch as a second chat", () =>
  Effect.gen(function* () {
    const importer = yield* makeImporter([]);
    const long = laterWebChat(["A", "B", "C", "D"], "2024-03-01T00:00:00.000Z");
    const short = laterWebChat(["A", "Another answer"], "2024-04-01T00:00:00.000Z");
    yield* importer.importWebChats({ projectId, chats: [long] });
    expect(yield* importer.importWebChats({ projectId, chats: [short] })).toMatchObject({
      newerCount: 1,
    });
    for (const chat of [short, long]) {
      expect(yield* importer.importWebChats({ projectId, chats: [chat] })).toMatchObject({
        existingCount: 1,
      });
    }
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("every import of chats holds back an update until it is done", () =>
  Effect.gen(function* () {
    const held: Array<string> = [];
    class Readers extends Set<() => ReadonlyArray<HeldWork>> {
      override add(read: () => ReadonlyArray<HeldWork>) {
        held.push(...read().map(({ holder }) => holder));
        return super.add(read);
      }
    }
    const readers = new Readers();
    const importer = yield* makeImporter([candidate(CODEX_MODEL_SELECTION, "held")]);
    yield* importer.run.pipe(
      Effect.andThen(Stream.runDrain(importer.importPeriod)),
      Effect.andThen(importer.importWebChats({ projectId, chats: [webChat()] })),
      Effect.provideService(MemoryWork, readers),
    );
    expect(held).toEqual(["chat-import", "chat-import", "chat-import"]);
    expect(readers.size).toBe(0);
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);
