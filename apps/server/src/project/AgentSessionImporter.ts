import {
  AgentSessionImportProjectChangedError,
  AgentSessionImportProjectNotFoundError,
  AgentSessionScanError,
  AgentSessionSource,
  type AgentSessionImportInput,
  type AgentSessionImportProgress,
  type AgentSessionImportResult,
  type AgentSessionPeriodImportInput,
  estimateImportBytes,
  IMPORT_FREE_SPACE_RESERVE_BYTES,
  ImportDiskFullError,
  type WebChat,
  type WebChatFindInput,
  type WebChatFindResult,
  type WebChatImportInput,
  type WebChatImportResult,
} from "@t3tools/contracts/agentSessions";
import { EventId, ProjectId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_MODEL, DEFAULT_MODEL_BY_PROVIDER } from "@t3tools/contracts/model";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
  OrchestrationV2ProviderThread,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  isRuntimeModeAbove,
  type RuntimeMode,
} from "@t3tools/contracts/providerPolicy";
import { normalizeProjectPathForComparison } from "@t3tools/shared/path";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import { holdsUpdate } from "../background/memoryWork.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ImportedHistory from "../orchestration-v2/importedHistory.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionMaintenance from "../orchestration-v2/ProjectionMaintenance.ts";
import { ProjectionStoreThreadNotFoundError } from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as ProviderSessionRuntime from "../persistence/ProviderSessionRuntime.ts";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import { freeBytesForImports } from "./importSpace.ts";
import * as AgentSessionScanner from "./AgentSessionScanner.ts";
import * as ProjectService from "./ProjectService.ts";

const IMPORT_EVENT_PREFIX = "agent-session-import:v2";
const isProjectionThreadNotFound = Schema.is(ProjectionStoreThreadNotFoundError);
// Keeps each IN (?) query below SQLite's 32,766 bound-parameter limit.
const THREAD_METADATA_BATCH_SIZE = 10_000;
const CLAUDE_SESSION_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type ImportOutcome = "imported" | "existing" | "thread-diverged" | "thread-deleting" | "failed";
type ImportSkipReason =
  | AgentSessionScanner.AgentSessionSkipReason
  | Exclude<ImportOutcome, "imported" | "existing">;

class AgentSessionUnresumableSessionError extends Schema.TaggedError<AgentSessionUnresumableSessionError>()(
  "AgentSessionUnresumableSessionError",
  {
    source: AgentSessionSource,
    providerSessionId: Schema.String,
  },
) {
  override get message(): string {
    return `Session '${this.providerSessionId}' from '${this.source}' cannot be resumed.`;
  }
}

class AgentSessionThreadProjectConflictError extends Schema.TaggedError<AgentSessionThreadProjectConflictError>()(
  "AgentSessionThreadProjectConflictError",
  {
    threadId: ThreadId,
    expectedProjectId: ProjectId,
    actualProjectId: ProjectId,
  },
) {
  override get message(): string {
    return `Imported thread '${this.threadId}' belongs to project '${this.actualProjectId}', not '${this.expectedProjectId}'.`;
  }
}

class AgentSessionThreadModifiedError extends Schema.TaggedError<AgentSessionThreadModifiedError>()(
  "AgentSessionThreadModifiedError",
  { threadId: ThreadId },
) {
  override get message(): string {
    return `Imported thread '${this.threadId}' already contains non-imported activity.`;
  }
}

class NativeHistoryUnsupportedError extends Schema.TaggedError<NativeHistoryUnsupportedError>()(
  "NativeHistoryUnsupportedError",
  { threadId: ThreadId },
) {
  override get message(): string {
    return `The agent of thread '${this.threadId}' cannot load its native session's history.`;
  }
}

// ACP imports read the history while holding the session-mutation lock, and an agent can
// leave session/resume or initialize unanswered. Longer than session/load's own deadline.
const NATIVE_HISTORY_READ_TIMEOUT = "2 minutes";

/**
 * Whether a thread bound to a native session still lacks its native history.
 * Once a turn has run, the native session also holds that turn's messages, so
 * its history can no longer be imported as run-less items.
 */
export function isNativeHistoryPending(input: {
  readonly historyOrigin: OrchestrationV2AppThread["historyOrigin"];
  readonly hasRun: boolean;
}): boolean {
  return input.historyOrigin !== "v1_import" && !input.hasRun;
}

/** Lets an import continue without its history, for an agent that resumes a session but cannot load it. */
export const resumeOnlyImportEvent = (
  { historyOrigin: _pending, ...thread }: OrchestrationV2AppThread,
  occurredAt: DateTime.Utc,
): OrchestrationV2DomainEvent => ({
  id: EventId.make(`${IMPORT_EVENT_PREFIX}:thread:${thread.id}:resume-only`),
  type: "thread.metadata-updated",
  threadId: thread.id,
  providerInstanceId: thread.providerInstanceId,
  occurredAt,
  payload: thread,
});

function dateTime(value: string): DateTime.Utc {
  return DateTime.makeUnsafe(value);
}

const messageEvents = (input: {
  readonly threadId: ThreadId;
  readonly index: number;
  readonly message: ImportedHistory.ImportedHistoryMessage;
}) => ImportedHistory.importedMessageEvents({ prefix: IMPORT_EVENT_PREFIX, ...input });

const importedContextUsage = (thread: AgentSessionScanner.AgentSessionThread) =>
  thread.contextTokens === null ? null : { usedTokens: thread.contextTokens };

const providerThreadEvent = (
  threadId: ThreadId,
  payload: OrchestrationV2ProviderThread,
): OrchestrationV2DomainEvent => ({
  id: EventId.make(`${IMPORT_EVENT_PREFIX}:provider-thread:${payload.id}`),
  type: "provider-thread.updated",
  threadId,
  driver: payload.driver,
  providerInstanceId: payload.providerInstanceId,
  occurredAt: payload.updatedAt,
  payload,
});

const SOURCE_NAMES: Record<AgentSessionSource | WebChat["source"], string> = {
  claudeAgent: "Claude Code",
  codex: "Codex",
  pi: "Pi",
  chatgpt: "ChatGPT",
  claude: "Claude",
};

/** The thread's first row: where the conversation came from and what is missing from it. */
function originNoticeEvent(input: {
  readonly threadId: ThreadId;
  readonly at: DateTime.Utc;
  readonly source: keyof typeof SOURCE_NAMES;
  readonly omittedMessageCount: number;
  readonly omittedMedia?: boolean;
  readonly isNewerVersion?: boolean;
}): OrchestrationV2DomainEvent {
  const { threadId, at, omittedMessageCount } = input;
  const message = [
    `Imported from ${SOURCE_NAMES[input.source]}.`,
    ...(omittedMessageCount > 0
      ? [
          `${omittedMessageCount} earlier ${omittedMessageCount === 1 ? "message was" : "messages were"} not imported. This chat keeps the first user message and the most recent history.`,
        ]
      : []),
    ...(input.omittedMedia === true ? ["Images, files and voice were left out."] : []),
    ...(input.isNewerVersion === true
      ? ["This is a newer version. The chat you already had in Fox is unchanged."]
      : []),
    "The original is unchanged.",
  ].join(" ");
  return {
    // The id predates the origin; a re-import has to update the row an older version wrote.
    id: EventId.make(`${IMPORT_EVENT_PREFIX}:history-truncated:${threadId}`),
    type: "turn-item.updated",
    threadId,
    occurredAt: at,
    payload: {
      id: TurnItemId.make(`${IMPORT_EVENT_PREFIX}:history-truncated:${threadId}`),
      threadId,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "completed",
      title: null,
      startedAt: at,
      completedAt: at,
      updatedAt: at,
      type: "system_notice",
      message,
    },
  };
}

/** A settled thread that holds only history, dated as the original conversation was. */
function importedThread(
  input: Pick<
    OrchestrationV2AppThread,
    | "id"
    | "projectId"
    | "title"
    | "modelSelection"
    | "runtimeMode"
    | "activeProviderThreadId"
    | "createdAt"
    | "updatedAt"
  > & { readonly worktree: { readonly path: string; readonly branch: string | null } | null },
): OrchestrationV2AppThread {
  const { worktree, ...thread } = input;
  return {
    ...thread,
    createdBy: "system",
    creationSource: "server",
    title: thread.title.trim() === "" ? "Untitled chat" : thread.title,
    providerInstanceId: thread.modelSelection.instanceId,
    interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
    branch: worktree?.branch ?? null,
    worktreePath: worktree?.path ?? null,
    linkedPullRequest: null,
    branchPullRequest: null,
    historyOrigin: "v1_import",
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: thread.id },
    forkedFrom: null,
    archivedAt: null,
    settledOverride: "settled",
    settledAt: thread.updatedAt,
    unsettledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    pinOrderKey: null,
    activeOrderKey: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
}

/** Later versions exist when the first one could not take a change made on the website. */
const webChatThreadId = (chat: Pick<WebChat, "source" | "id">, version = 1) =>
  ThreadId.make(`import:web:${chat.source}:${chat.id}${version === 1 ? "" : `:${version}`}`);

const make = Effect.gen(function* () {
  const scanner = yield* AgentSessionScanner.AgentSessionScanner;
  const sql = yield* SqlClient.SqlClient;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projects = yield* ProjectService.ProjectService;
  const eventSink = yield* EventSink.EventSinkV2;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const runtimes = yield* ProviderSessionRuntime.ProviderSessionRuntimeRepository;
  const registry = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
  const threadCommands = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const ceiling = settingsService.managedPolicy?.limits?.maxRuntimeMode;

  const { stateDir } = yield* ServerConfig.ServerConfig;

  const readFreeBytes = freeBytesForImports(stateDir);
  const requireSpaceFor = Effect.fnUntraced(function* (
    messages: ReadonlyArray<{ readonly text: string }>,
  ) {
    const freeBytes = yield* readFreeBytes;
    const textBytes = messages.reduce((sum, { text }) => sum + Buffer.byteLength(text), 0);
    const neededBytes = estimateImportBytes({ textBytes, messageCount: messages.length });
    if (freeBytes !== null && freeBytes < neededBytes + IMPORT_FREE_SPACE_RESERVE_BYTES) {
      return yield* new ImportDiskFullError({ freeBytes });
    }
  });

  const requireProject = (projectId: ProjectId) =>
    projects.getById(projectId).pipe(
      Effect.mapError((cause) => new AgentSessionScanError({ operation: "read-projects", cause })),
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(new AgentSessionImportProjectNotFoundError({ projectId })),
          onSome: Effect.succeed,
        }),
      ),
    );
  const readProjectSettings = (project: Effect.Success<ReturnType<typeof requireProject>>) =>
    settingsService.getSettings.pipe(
      Effect.mapError((cause) => new AgentSessionScanError({ operation: "read-settings", cause })),
      Effect.map((settings) => resolveProjectSettings(settings, project.id, project).settings),
    );
  const withinCeiling = (mode: RuntimeMode) =>
    ceiling !== undefined && isRuntimeModeAbove(mode, ceiling) ? ceiling : mode;

  // Import event ids name a message slot, and a slot's later revisions need their own.
  const withFreshIds = (threadId: ThreadId, events: ReadonlyArray<OrchestrationV2DomainEvent>) =>
    Effect.forEach(events, (event) =>
      Effect.map(idAllocator.allocate.event({ threadId }), (id) => ({ ...event, id })),
    );

  const repairNativeContext = Effect.fn("AgentSessionImporter.repairNativeContext")(function* (
    threadId: ThreadId,
    source: string,
  ) {
    if (source !== "codex" && source !== "claudeAgent") return;
    const records = yield* orchestrator
      .getThreadRecords(
        threadId,
        ["messages", "turnItems"],
        ImportedHistory.importedUserHistoryFilter,
      )
      .pipe(
        Effect.catchTags({
          OrchestratorProjectionError: (error) =>
            isProjectionThreadNotFound(error.cause) ? Effect.succeed(null) : Effect.fail(error),
        }),
      );
    if (records === null || records.thread.deletedAt !== null) return;
    const events = ImportedHistory.repairImportedUserMessages(source, records);
    if (events.length > 0) yield* eventSink.write({ events });
  });

  /**
   * The original can change after the import. A thread without runs holds only imported history,
   * so it takes the changed messages. `onCurrent` runs once the thread holds exactly `messages`.
   * With `newestAt`, a thread whose imported history is at least that new stays as it is.
   */
  const refreshThread = <E>(input: {
    readonly threadId: ThreadId;
    readonly messages: ReadonlyArray<ImportedHistory.ImportedHistoryMessage>;
    readonly newestAt?: DateTime.Utc;
    readonly nativeThread?: AgentSessionScanner.AgentSessionThread;
    readonly notice: (at: DateTime.Utc) => OrchestrationV2DomainEvent;
    readonly onCurrent: Effect.Effect<void, E>;
  }) =>
    threadCommands.withLock(
      input.threadId,
      Effect.gen(function* () {
        const { threadId, messages } = input;
        const { nativeThread } = input;
        if (nativeThread !== undefined) {
          yield* repairNativeContext(threadId, nativeThread.source);
        }
        const {
          thread,
          messages: stored,
          runs,
          providerThreads,
        } = yield* orchestrator.getThreadRecords(threadId, ["messages", "runs", "providerThreads"]);
        if (thread.deletedAt !== null || thread.historyOrigin !== "v1_import") {
          return "thread-diverged" as const;
        }
        const usedSlots = stored.map(({ id }) => Number(id.slice(threadId.length + 1)));
        let nextSlot = usedSlots.reduce(
          (next, slot) => (Number.isSafeInteger(slot) ? Math.max(next, slot + 1) : next),
          0,
        );
        const changed = messages.flatMap((message, index) =>
          stored[index]?.role === message.role && stored[index]?.text === message.text
            ? []
            : messageEvents({
                threadId,
                index: Number.isSafeInteger(usedSlots[index]) ? usedSlots[index]! : nextSlot++,
                message,
              }),
        );
        // Turns run here measure the context themselves.
        const contextUsage =
          nativeThread === undefined || runs.length > 0
            ? []
            : providerThreads
                .filter(
                  (providerThread) =>
                    providerThread.id === thread.activeProviderThreadId &&
                    (providerThread.contextUsage?.usedTokens ?? null) !==
                      nativeThread.contextTokens,
                )
                .map((providerThread) =>
                  providerThreadEvent(threadId, {
                    ...providerThread,
                    contextUsage: importedContextUsage(nativeThread),
                    updatedAt: dateTime(nativeThread.updatedAt),
                  }),
                );
        if (changed.length === 0 && stored.length === messages.length) {
          if (contextUsage.length > 0) {
            yield* eventSink.write({ events: yield* withFreshIds(threadId, contextUsage) });
          }
          yield* input.onCurrent;
          return "current" as const;
        }
        const { newestAt } = input;
        if (
          newestAt !== undefined &&
          stored.some(
            ({ runId, createdAt }) =>
              runId === null && DateTime.isGreaterThanOrEqualTo(createdAt, newestAt),
          )
        ) {
          return "existing" as const;
        }
        if (runs.length > 0) {
          // Turns run here shift positions against a capped transcript window, so match
          // by content: only a transcript message the thread lacks counts as skipped.
          const unmatched = new Map<string, number>();
          for (const { role, text } of stored) {
            const key = `${role}:${text}`;
            unmatched.set(key, (unmatched.get(key) ?? 0) + 1);
          }
          const holdsAll = messages.every(({ role, text }) => {
            const key = `${role}:${text}`;
            const left = unmatched.get(key) ?? 0;
            unmatched.set(key, left - 1);
            return left > 0;
          });
          return holdsAll ? ("existing" as const) : ("thread-diverged" as const);
        }
        if (stored.length > messages.length) return "thread-diverged" as const;
        yield* eventSink.write({
          events: yield* withFreshIds(threadId, [
            input.notice(thread.createdAt),
            ...changed,
            ...contextUsage,
          ]),
        });
        yield* input.onCurrent;
        return "updated" as const;
      }),
    );

  /**
   * Creates the thread, or brings a deleted one back as its original alone. Null while the
   * deleted one cannot be purged yet, and empty when another thread owns the native session.
   */
  const createThread = (input: {
    readonly threadId: ThreadId;
    readonly wasDeleted: boolean;
    readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
    readonly providerThread?: OrchestrationV2ProviderThread;
  }) => {
    const owner =
      input.providerThread === undefined ? {} : { unlessNativeThreadOwned: input.providerThread };
    if (!input.wasDeleted) return eventSink.write({ ...owner, events: input.events });
    // Finish its purge, then create it again in the tombstone: clients reload a thread whose
    // replay holds a creation.
    return threadCommands.withLock(
      input.threadId,
      Effect.gen(function* () {
        yield* maintenance.purgeDeletedThread(input.threadId);
        // The purge leaves a thread that a live fork still shows or that queued teardown
        // still reads; its title marks one that ran. That teardown works by thread id,
        // so it must not find the thread restored.
        const kept = yield* orchestrator.getThreadRecords(input.threadId, []);
        if (
          kept.thread.deletedAt === null ||
          kept.thread.title !== ProjectionMaintenance.DELETED_THREAD_TITLE
        ) {
          return null;
        }
        // The tombstone keeps the first import's creation event, and its id with it.
        return yield* eventSink.write({
          ...owner,
          events: yield* withFreshIds(input.threadId, input.events),
        });
      }),
    );
  };

  const runImport = Effect.fn("AgentSessionImporter.runImport")(function* (
    input: AgentSessionImportInput,
    period?: {
      readonly days: number | null;
      readonly includeArchived?: boolean | undefined;
      readonly onProgress: (progress: AgentSessionImportProgress) => Effect.Effect<void>;
    },
  ) {
    const project = yield* requireProject(input.projectId);
    if (
      input.expectedWorkspaceRoot !== undefined &&
      normalizeProjectPathForComparison(project.workspaceRoot) !==
        normalizeProjectPathForComparison(input.expectedWorkspaceRoot)
    ) {
      return yield* new AgentSessionImportProjectChangedError({ projectId: input.projectId });
    }
    // Imports run in full access, except under a policy ceiling: then in the project's default,
    // which the policy keeps under it, so imported threads never sit above the ceiling.
    const runtimeMode =
      ceiling === undefined
        ? DEFAULT_RUNTIME_MODE
        : withinCeiling((yield* readProjectSettings(project)).defaultRuntimeMode);
    const runtimeRows = yield* runtimes
      .list()
      .pipe(
        Effect.mapError(
          (cause) => new AgentSessionScanError({ operation: "read-projects", cause }),
        ),
      );
    // The thread's project owns its transcripts: a linked worktree import records the worktree as cwd.
    // A deleted thread's transcripts are not imported any more, so the scan reads them again.
    const importedRows = runtimeRows.flatMap((runtime) => {
      const sources = AgentSessionScanner.decodeImportedTranscriptPayload(
        runtime.runtimePayload,
      ).pipe(
        Option.flatMapNullishOr((payload) => payload.importedTranscripts),
        Option.getOrElse(() => []),
      );
      return sources.length === 0 ? [] : [{ threadId: runtime.threadId, sources }];
    });
    const completedSources: Array<(typeof importedRows)[number]["sources"][number]> = [];
    for (let offset = 0; offset < importedRows.length; offset += THREAD_METADATA_BATCH_SIZE) {
      const batch = importedRows.slice(offset, offset + THREAD_METADATA_BATCH_SIZE);
      const threads = yield* orchestrator
        .getThreadLinkMetadata(batch.map(({ threadId }) => threadId))
        .pipe(
          Effect.mapError(
            (cause) => new AgentSessionScanError({ operation: "read-projects", cause }),
          ),
        );
      for (const { threadId, sources } of batch) {
        if (threads[threadId]?.projectId === input.projectId) {
          for (const source of sources) completedSources.push(source);
        }
      }
    }
    let total = 0;
    let done = 0;
    const report = () => {
      if (period === undefined) return Effect.void;
      const continuedCount = skipped.get("thread-diverged") ?? 0;
      return period.onProgress({
        total,
        done: Math.min(done, total),
        importedCount,
        continuedCount,
        skippedCount: skippedCount - continuedCount,
      });
    };
    const outcomes = scanner.recentThreads(
      project.workspaceRoot,
      completedSources,
      period === undefined
        ? undefined
        : {
            period: { days: period.days, includeArchived: period.includeArchived },
            onTotal: (count) =>
              Effect.suspend(() => {
                total = count;
                return report();
              }),
          },
    );
    const importedThreadIds = new Set<ThreadId>();
    let importedCount = 0;
    let skippedCount = 0;
    const skipped = new Map<ImportSkipReason, number>();
    const skip = (reason: ImportSkipReason) => {
      skippedCount += 1;
      skipped.set(reason, (skipped.get(reason) ?? 0) + 1);
    };

    yield* Stream.runForEach(outcomes, (outcome) =>
      Effect.gen(function* () {
        if (period !== undefined && outcome._tag === "Importable") {
          yield* requireSpaceFor(outcome.thread.messages);
        }
        if (outcome._tag === "Skipped") {
          skip(outcome.reason);
          return;
        }
        const source = outcome.source;
        const threadId = ThreadId.make(
          `import:${source.providerInstanceId}:${source.providerSessionId}`,
        );
        if (outcome._tag === "AlreadyImported") {
          if (source.provider === "codex" || source.provider === "claudeAgent") {
            yield* threadCommands
              .withLock(threadId, repairNativeContext(threadId, source.provider))
              .pipe(
                Effect.catch((cause) => {
                  skip("failed");
                  return Effect.logWarning("Could not repair imported history", {
                    threadId,
                    cause,
                  });
                }),
              );
          }
          importedThreadIds.add(threadId);
          return;
        }
        if (outcome._tag === "Duplicate") {
          if (importedThreadIds.has(threadId)) {
            yield* runtimes.recordImportedTranscript({ threadId, source }).pipe(Effect.ignore);
          }
          return;
        }

        const imported: ImportOutcome = yield* Effect.gen(function* () {
          const thread = outcome.thread;
          if (
            thread.source === "claudeAgent" &&
            !CLAUDE_SESSION_ID_PATTERN.test(thread.providerSessionId)
          ) {
            return yield* new AgentSessionUnresumableSessionError({
              source: thread.source,
              providerSessionId: thread.providerSessionId,
            });
          }
          const driver = ProviderDriverKind.make(thread.source);
          // Pi resumes by session file path; its session UUID only names the thread.
          const nativeThreadId =
            thread.source === "pi" ? source.filePath : thread.providerSessionId;
          const persistRuntime = runtimes.upsert({
            threadId,
            providerName: driver,
            providerInstanceId: thread.providerInstanceId,
            adapterKey: driver,
            runtimeMode,
            status: "stopped",
            lastSeenAt: thread.updatedAt,
            resumeCursor:
              thread.source === "claudeAgent"
                ? { threadId, resume: thread.providerSessionId }
                : { threadId: nativeThreadId },
            runtimePayload: { cwd: outcome.worktree?.path ?? project.workspaceRoot },
          });
          const existing = yield* Effect.option(orchestrator.getThreadRecords(threadId, []));
          if (Option.isSome(existing)) {
            // A deleted thread is created again below, in the project that imports it now.
            if (
              existing.value.thread.deletedAt === null &&
              existing.value.thread.projectId !== input.projectId
            ) {
              return yield* new AgentSessionThreadProjectConflictError({
                threadId,
                expectedProjectId: input.projectId,
                actualProjectId: existing.value.thread.projectId,
              });
            }
            if (existing.value.thread.historyOrigin !== "v1_import") {
              return yield* new AgentSessionThreadModifiedError({ threadId });
            }
          }
          if (Option.isSome(existing) && existing.value.thread.deletedAt === null) {
            // Record the transcript only once the thread holds exactly its messages.
            const current = yield* refreshThread({
              threadId,
              messages: thread.messages,
              nativeThread: thread,
              notice: (at) =>
                originNoticeEvent({
                  threadId,
                  at,
                  source: thread.source,
                  omittedMessageCount: thread.omittedMessageCount,
                }),
              onCurrent: persistRuntime.pipe(
                Effect.andThen(runtimes.recordImportedTranscript({ threadId, source })),
              ),
            });
            if (current !== "current" && current !== "updated") return current;
            importedThreadIds.add(threadId);
            return "existing" as const;
          }

          const model = thread.model ?? DEFAULT_MODEL_BY_PROVIDER[driver] ?? DEFAULT_MODEL;
          const providerThreadId = idAllocator.derive.providerThread({
            driver,
            providerInstanceId: thread.providerInstanceId,
            nativeThreadId,
          });
          const createdAt = dateTime(thread.createdAt);
          const updatedAt = dateTime(thread.updatedAt);
          const appThread = importedThread({
            id: threadId,
            projectId: input.projectId,
            title: thread.title,
            modelSelection: { instanceId: thread.providerInstanceId, model },
            runtimeMode,
            activeProviderThreadId: providerThreadId,
            createdAt,
            updatedAt,
            worktree: outcome.worktree,
          });
          const providerThread: OrchestrationV2ProviderThread = {
            id: providerThreadId,
            driver,
            providerInstanceId: thread.providerInstanceId,
            providerSessionId: null,
            appThreadId: threadId,
            ownerNodeId: null,
            nativeThreadRef: {
              driver,
              nativeId: nativeThreadId,
              strength: "strong",
            },
            nativeConversationHeadRef: null,
            status: "idle",
            firstRunOrdinal: null,
            lastRunOrdinal: null,
            handoffIds: [],
            forkedFrom: null,
            contextUsage: importedContextUsage(thread),
            pendingBackgroundTasks: [],
            createdAt,
            updatedAt,
          };

          const events: ReadonlyArray<OrchestrationV2DomainEvent> = [
            {
              id: EventId.make(`${IMPORT_EVENT_PREFIX}:thread:${threadId}:created`),
              type: "thread.created",
              threadId,
              providerInstanceId: thread.providerInstanceId,
              occurredAt: createdAt,
              payload: appThread,
            },
            originNoticeEvent({
              threadId,
              at: createdAt,
              source: thread.source,
              omittedMessageCount: thread.omittedMessageCount,
            }),
            ...thread.messages.flatMap((message, index) =>
              messageEvents({ threadId, index, message }),
            ),
            providerThreadEvent(threadId, providerThread),
          ];
          const committed = yield* createThread({
            threadId,
            wasDeleted: Option.isSome(existing),
            events,
            providerThread,
          });
          if (committed === null) return "thread-deleting" as const;
          if (committed.length === 0) return "existing" as const;
          yield* persistRuntime;
          yield* runtimes.recordImportedTranscript({ threadId, source });
          return "imported" as const;
        }).pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Could not import an agent session", {
              provider: outcome.thread.source,
              sessionId: outcome.thread.providerSessionId,
              cause,
            }).pipe(Effect.as("failed" as const)),
          ),
        );
        if (imported === "imported") {
          importedThreadIds.add(threadId);
          importedCount += 1;
        } else if (imported !== "existing") {
          skip(imported);
        }
      }).pipe(
        // Stopping between two threads leaves none half written.
        Effect.uninterruptible,
        Effect.andThen(
          Effect.suspend(() => {
            done += 1;
            return report();
          }),
        ),
      ),
    );
    // Transcripts that hold no conversation produce no outcome.
    done = total;
    yield* report();
    if (skippedCount > 0) {
      yield* Effect.logWarning("Skipped agent sessions during import", {
        projectId: input.projectId,
        skipped: Object.fromEntries(skipped),
      });
    }

    return { importedCount, skippedCount } satisfies AgentSessionImportResult;
  }, holdsUpdate("chat-import"));

  const importRecentAgentThreads = (input: AgentSessionImportInput) =>
    runImport(input).pipe(
      // Only a period import checks the space.
      Effect.catchTags({ ImportDiskFullError: Effect.die }),
    );

  /** Imports a whole period, however many sessions it holds. Interrupting it keeps what is done. */
  const importPeriod = ({ days, includeArchived, ...input }: AgentSessionPeriodImportInput) =>
    Stream.callback<AgentSessionImportProgress, Effect.Error<ReturnType<typeof runImport>>>(
      (queue) =>
        runImport(input, {
          days,
          includeArchived,
          onProgress: (progress) => Queue.offer(queue, progress).pipe(Effect.asVoid),
        }).pipe(
          Effect.matchCauseEffect({
            onFailure: (cause) => Queue.failCause(queue, cause),
            onSuccess: () => Queue.end(queue),
          }),
          Effect.forkScoped,
        ),
    );

  /**
   * Chats of a chatgpt.com or claude.ai data export. No agent here has a session for them, so
   * the first run gets the history as context, whichever agent it uses.
   */
  const importWebChats = Effect.fn("AgentSessionImporter.importWebChats")(function* (
    input: WebChatImportInput,
  ) {
    const project = yield* requireProject(input.projectId);
    yield* requireSpaceFor(input.chats.flatMap((chat) => chat.messages));
    const settings = yield* readProjectSettings(project);
    const runtimeMode = withinCeiling(settings.defaultRuntimeMode);
    const modelSelection = input.modelSelection ??
      settings.defaultModelSelection ?? {
        instanceId: ProviderInstanceId.make("codex"),
        model: DEFAULT_MODEL,
      };
    const result = {
      importedCount: 0,
      newerCount: 0,
      updatedCount: 0,
      existingCount: 0,
      skippedCount: 0,
    };
    for (const chat of input.chats) {
      const outcome = yield* importWebChat(chat, {
        projectId: project.id,
        runtimeMode,
        modelSelection,
      }).pipe(
        Effect.uninterruptible,
        Effect.catch((cause) =>
          Effect.logWarning("Could not import a web chat", { source: chat.source, cause }).pipe(
            Effect.as("skippedCount" as const),
          ),
        ),
      );
      result[outcome] += 1;
    }
    return result satisfies WebChatImportResult;
  }, holdsUpdate("chat-import"));

  const findWebChats = Effect.fn("AgentSessionImporter.findWebChats")(function* (
    input: WebChatFindInput,
  ) {
    const threads = yield* orchestrator
      .getThreadLinkMetadata(input.chats.map((chat) => webChatThreadId(chat)))
      .pipe(
        Effect.mapError(
          (cause) => new AgentSessionScanError({ operation: "read-projects", cause }),
        ),
      );
    return {
      freeBytes: yield* readFreeBytes,
      chats: input.chats.flatMap(({ source, id }) => {
        const threadId = webChatThreadId({ source, id });
        const thread = threads[threadId];
        const projectId = thread?.projectId;
        return projectId == null ? [] : [{ source, id, threadId, projectId }];
      }),
    } satisfies WebChatFindResult;
  });

  const importWebChat = Effect.fnUntraced(function* (
    chat: WebChat,
    target: Pick<OrchestrationV2AppThread, "projectId" | "runtimeMode" | "modelSelection">,
  ) {
    const created = DateTime.make(chat.createdAt);
    const updated = DateTime.make(chat.updatedAt);
    if (Option.isNone(created) || Option.isNone(updated) || chat.messages.length === 0) {
      return "skippedCount" as const;
    }
    const messages = chat.messages.map((message) => ({
      ...message,
      createdAt: Option.isSome(DateTime.make(message.createdAt))
        ? message.createdAt
        : chat.createdAt,
    }));
    // Asks the newest version first: an older one stays behind it on purpose.
    const threads: Array<{ readonly exists: boolean; readonly isLive: boolean }> = [];
    do {
      const thread = yield* Effect.option(
        orchestrator.getThreadRecords(webChatThreadId(chat, threads.length + 1), []),
      );
      threads.push({
        exists: Option.isSome(thread),
        isLive: Option.isSome(thread) && thread.value.thread.deletedAt === null,
      });
    } while (threads.at(-1)?.exists === true);
    const isNewerVersion = threads.some(({ isLive }) => isLive);
    const newestAt = messages.reduce(
      (newest, { createdAt }) => DateTime.max(newest, dateTime(createdAt)),
      updated.value,
    );
    for (let version = threads.length; version >= 1; version--) {
      if (threads[version - 1]?.isLive !== true) continue;
      const threadId = webChatThreadId(chat, version);
      const outcome = yield* refreshThread({
        threadId,
        messages,
        newestAt,
        notice: (at) => originNoticeEvent({ ...chat, threadId, at, isNewerVersion: version > 1 }),
        onCurrent: Effect.void,
      });
      if (outcome === "updated") return "updatedCount" as const;
      if (outcome !== "thread-diverged") return "existingCount" as const;
    }
    const freeSlot = threads.findIndex(({ isLive }) => !isLive);
    const threadId = webChatThreadId(chat, freeSlot + 1);
    const title = `${chat.title.trim() === "" ? "Untitled chat" : chat.title} (newer version)`;
    const committed = yield* createThread({
      threadId,
      wasDeleted: threads[freeSlot]?.exists === true,
      events: [
        {
          id: EventId.make(`${IMPORT_EVENT_PREFIX}:thread:${threadId}:created`),
          type: "thread.created",
          threadId,
          providerInstanceId: target.modelSelection.instanceId,
          occurredAt: created.value,
          payload: importedThread({
            ...target,
            id: threadId,
            title: isNewerVersion ? title : chat.title,
            activeProviderThreadId: null,
            createdAt: created.value,
            updatedAt: updated.value,
            worktree: null,
          }),
        },
        originNoticeEvent({ ...chat, threadId, at: created.value, isNewerVersion }),
        ...messages.flatMap((message, index) => messageEvents({ threadId, index, message })),
      ],
    });
    if (committed === null) return "skippedCount" as const;
    return isNewerVersion ? ("newerCount" as const) : ("importedCount" as const);
  });

  const readRecordedSession = (
    input: Parameters<AgentSessionScanner.AgentSessionScanner["Service"]["readNativeSession"]>[0],
  ) =>
    scanner.readNativeSession(input).pipe(
      Effect.timeoutOption(NATIVE_HISTORY_READ_TIMEOUT),
      Effect.map(Option.getOrNull),
      Effect.orElseSucceed(() => null),
      Effect.map((record) =>
        record?.runtimeMode === undefined
          ? record
          : { ...record, runtimeMode: withinCeiling(record.runtimeMode) },
      ),
    );

  /**
   * Loading a native session replays its history only into the adapter's own
   * snapshot, so copy that snapshot into the thread as run-less history. The
   * `v1_import` origin keeps it in forks and marks the import done, so a call
   * after a failed read can retry without importing the conversation twice.
   */
  const importNativeHistory = Effect.fn("importNativeHistoryV2")(function* (input: {
    readonly threadId: ThreadId;
    readonly workspaceRoot: string;
    readonly preferRecord?: boolean;
    readonly recorded?: AgentSessionScanner.RecordedNativeSession | null;
  }) {
    const pendingThread = Effect.map(
      orchestrator.getThreadRecords(input.threadId, ["providerThreads", "runs"]),
      (records) =>
        records.thread.deletedAt === null &&
        isNativeHistoryPending({
          historyOrigin: records.thread.historyOrigin,
          hasRun: records.runs.length > 0,
        })
          ? records
          : null,
    );
    // Thread commands write whole thread rows, so hold their lock from the
    // re-read through the write to keep both this marker and their changes.
    const commit = (messages: ReadonlyArray<ImportedHistory.ImportedHistoryEntry>) =>
      threadCommands.withLock(
        input.threadId,
        Effect.gen(function* () {
          const current = yield* pendingThread;
          if (current === null) return 0;
          yield* eventSink.write({
            events: [
              ...messages.flatMap((message, index) =>
                ImportedHistory.importedMessageEvents({
                  prefix: IMPORT_EVENT_PREFIX,
                  threadId: input.threadId,
                  index,
                  message,
                }),
              ),
              {
                id: EventId.make(`${IMPORT_EVENT_PREFIX}:thread:${input.threadId}:native-history`),
                type: "thread.metadata-updated",
                threadId: input.threadId,
                providerInstanceId: current.thread.providerInstanceId,
                occurredAt: yield* DateTime.now,
                payload: { ...current.thread, historyOrigin: "v1_import" },
              },
            ],
          });
          return messages.length;
        }),
      );
    const allowResumeOnly = threadCommands.withLock(
      input.threadId,
      Effect.gen(function* () {
        const current = yield* pendingThread;
        if (current?.thread.historyOrigin !== "native_pending") return;
        yield* eventSink.write({
          events: [resumeOnlyImportEvent(current.thread, yield* DateTime.now)],
        });
      }),
    );
    const { thread, providerThreads, runs } = yield* orchestrator.getThreadRecords(input.threadId, [
      "providerThreads",
      "runs",
    ]);
    const providerThread = providerThreads.find(
      (candidate) => candidate.appThreadId === input.threadId && candidate.nativeThreadRef !== null,
    );
    if (thread.deletedAt !== null) return 0;
    if (!isNativeHistoryPending({ historyOrigin: thread.historyOrigin, hasRun: runs.length > 0 })) {
      if (
        providerThread !== undefined &&
        (input.preferRecord || thread.historyOrigin === "v1_import")
      ) {
        yield* threadCommands.withLock(
          input.threadId,
          repairNativeContext(input.threadId, providerThread.driver),
        );
      }
      return 0;
    }
    const nativeThreadId = providerThread?.nativeThreadRef?.nativeId;
    if (providerThread === undefined || nativeThreadId == null) {
      if (input.preferRecord)
        return yield* new NativeHistoryUnsupportedError({ threadId: input.threadId });
      return 0;
    }
    if (input.preferRecord) {
      const recorded =
        input.recorded === undefined
          ? yield* scanner
              .readNativeHistory({
                source: providerThread.driver,
                providerInstanceId: providerThread.providerInstanceId,
                sessionId: nativeThreadId,
                cwd: thread.worktreePath ?? input.workspaceRoot,
                since: Number.NEGATIVE_INFINITY,
              })
              .pipe(
                Effect.timeoutOption(NATIVE_HISTORY_READ_TIMEOUT),
                Effect.map(Option.getOrNull),
                Effect.orElseSucceed(() => null),
              )
          : (input.recorded?.entries ?? null);
      if (recorded !== null) return yield* commit(recorded);
    }
    const providerSessionId = yield* idAllocator.allocate.providerSession({
      providerInstanceId: providerThread.providerInstanceId,
      threadId: input.threadId,
    });
    // The registry admits this open against sign-in changes, like any other open.
    const adapter = yield* registry.get(thread.modelSelection.instanceId);
    const snapshot = yield* adapter
      .openSession({
        threadId: input.threadId,
        providerSessionId,
        modelSelection: thread.modelSelection,
        runtimePolicy: {
          runtimeMode: thread.runtimeMode,
          interactionMode: thread.interactionMode,
          cwd: thread.worktreePath ?? input.workspaceRoot,
        },
        initialNativeThreadId: nativeThreadId,
        requireExistingSession: true,
        ...(providerThread.nativeMetadata?.itemIdentityVersion === undefined
          ? {}
          : {
              initialProviderItemIdentityVersion: providerThread.nativeMetadata.itemIdentityVersion,
            }),
      })
      .pipe(
        Effect.flatMap(
          Effect.fnUntraced(function* (session) {
            // session/resume replays nothing, so its empty snapshot is not an empty conversation.
            if (!session.providerSession.capabilities.threads.canReadThreadSnapshot) {
              return yield* new NativeHistoryUnsupportedError({ threadId: input.threadId });
            }
            return yield* session.readThreadSnapshot({ providerThread });
          }),
        ),
        Effect.timeout(NATIVE_HISTORY_READ_TIMEOUT),
        Effect.scoped,
        // An adopted terminal session stays blocked: its record can still be read later.
        Effect.tapErrorTag("NativeHistoryUnsupportedError", () =>
          input.preferRecord ? Effect.void : allowResumeOnly,
        ),
      );
    const reasoningIds = new Set(snapshot.reasoningMessageIds);
    const messages = snapshot.messages.flatMap((message) => {
      if (message.role !== "user" && message.role !== "assistant") return [];
      const text =
        message.role === "user"
          ? AgentSessionScanner.nativeImportedUserText(providerThread.driver, message.text)
          : message.text;
      return text.trim() === ""
        ? []
        : [
            {
              role: reasoningIds.has(message.id) ? ("reasoning" as const) : message.role,
              text,
              createdAt: DateTime.formatIso(message.createdAt),
            },
          ];
    });
    return yield* commit(messages);
  }, holdsUpdate("chat-import"));

  const repairNativeExec = Effect.fn("AgentSessionImporter.repairNativeExec")(function* (
    threadId: ThreadId,
  ) {
    const readWrapperIds = sql<{ readonly id: string }>`
      SELECT turn_item_id AS id
      FROM orchestration_v2_projection_turn_items
      WHERE thread_id = ${threadId}
        AND run_id IS NULL AND type = 'dynamic_tool'
        AND (turn_item_id GLOB 'agent-session-import:v2:turn-item:*' OR turn_item_id GLOB 'native-return:*')
        AND json_extract(payload_json, '$.toolName') = 'exec'
        AND EXISTS (
          SELECT 1 FROM orchestration_v2_projection_provider_threads
          WHERE thread_id = ${threadId} AND driver = 'codex'
        )
    `;
    const readWrappers = Effect.gen(function* () {
      const ids = yield* readWrapperIds;
      const items = yield* Effect.forEach(ids, ({ id }) =>
        orchestrator.getTurnItem({ threadId, itemId: TurnItemId.make(id) }),
      );
      return items.filter(
        (item): item is Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }> =>
          item?.type === "dynamic_tool" && item.toolName === "exec",
      );
    });
    const wrappers = yield* readWrappers;
    if (wrappers.length === 0) return;
    const { thread, providerThreads } = yield* orchestrator.getThreadRecords(threadId, [
      "providerThreads",
    ]);
    if (thread.deletedAt !== null || thread.projectId === null) return;
    const project = yield* requireProject(thread.projectId);
    const since = Math.min(
      ...wrappers.map((item) => DateTime.toEpochMillis(item.startedAt ?? item.updatedAt)),
    );
    const replacements = new Map<
      string,
      {
        readonly call: NonNullable<AgentSessionScanner.RecordedHistoryEntry["replacesExec"]>;
        readonly items: ImportedHistory.ImportedHistoryEntry[];
      }
    >();
    for (const providerThread of providerThreads) {
      const sessionId = providerThread.nativeThreadRef?.nativeId;
      if (providerThread.driver !== "codex" || sessionId == null) continue;
      const entries = yield* scanner
        .readNativeHistory({
          source: providerThread.driver,
          providerInstanceId: providerThread.providerInstanceId,
          sessionId,
          cwd: thread.worktreePath ?? project.workspaceRoot,
          since,
          includeExecReplacements: true,
        })
        .pipe(Effect.orElseSucceed(() => null));
      for (const { replacesExec, ...item } of entries ?? []) {
        if (replacesExec === undefined) continue;
        const key = `${providerThread.id}:${replacesExec.callId}`;
        const existing = replacements.get(key);
        if (existing === undefined) replacements.set(key, { call: replacesExec, items: [item] });
        else existing.items.push(item);
      }
    }
    if (replacements.size === 0) return;
    yield* threadCommands.withLock(
      threadId,
      Effect.gen(function* () {
        const { thread: current } = yield* orchestrator.getThreadRecords(threadId, []);
        if (current.deletedAt !== null) return;
        const events: OrchestrationV2DomainEvent[] = [];
        const wrapperKey = (createdAt: number, input: unknown, output: unknown) =>
          JSON.stringify([createdAt, input, output]);
        const callsByKey = Map.groupBy(replacements.values(), ({ call }) =>
          wrapperKey(Date.parse(call.createdAt), call.input, call.output),
        );
        const remaining = new Set((yield* readWrapperIds).map(({ id }) => id));
        const wrappersByKey = Map.groupBy(
          wrappers.filter(({ id }) => remaining.has(id)),
          (item) =>
            wrapperKey(
              DateTime.toEpochMillis(item.startedAt ?? item.updatedAt),
              item.input,
              item.output,
            ),
        );
        for (const [key, existing] of wrappersByKey) {
          const matches = callsByKey.get(key);
          if (matches?.length !== 1 || existing.length !== 1) continue;
          const wrapper = existing[0]!;
          for (const [index, message] of matches[0]!.items.entries()) {
            const [event] = ImportedHistory.importedMessageEvents({
              prefix: IMPORT_EVENT_PREFIX,
              threadId,
              index,
              message,
            });
            if (event?.type !== "turn-item.updated") continue;
            const id =
              index === 0 ? wrapper.id : ImportedHistory.importedExecItemId(wrapper.id, index);
            events.push({
              ...event,
              id: yield* idAllocator.allocate.event({ threadId }),
              payload: { ...event.payload, id },
            });
          }
        }
        if (events.length > 0) yield* eventSink.write({ events });
      }),
    );
  });

  return {
    importRecentAgentThreads,
    importPeriod,
    importWebChats,
    findWebChats,
    importNativeHistory,
    readRecordedSession,
    repairNativeExec,
  };
});

type AgentSessionImporterShape = Effect.Success<typeof make>;

export class AgentSessionImporter extends Context.Service<
  AgentSessionImporter,
  AgentSessionImporterShape
>()("t3/project/AgentSessionImporter") {}

/** The one part of the importer that provider sessions use. */
export class NativeHistoryImporter extends Context.Service<
  NativeHistoryImporter,
  Pick<AgentSessionImporterShape, "importNativeHistory" | "readRecordedSession">
>()("t3/project/AgentSessionImporter/NativeHistoryImporter") {}

export const layer = Layer.effect(
  NativeHistoryImporter,
  Effect.map(AgentSessionImporter, ({ importNativeHistory, readRecordedSession }) => ({
    importNativeHistory,
    readRecordedSession,
  })),
).pipe(Layer.provideMerge(Layer.effect(AgentSessionImporter, make)));
