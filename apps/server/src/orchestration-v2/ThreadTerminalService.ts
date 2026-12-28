import { AgentSessionScanner } from "../project/AgentSessionScanner.ts";
import { CheckpointServiceV2 } from "./CheckpointService.ts";
import {
  importedMessageEvents,
  importedUserHistoryFilter,
  repairImportedUserMessages,
} from "./importedHistory.ts";
import { EventId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  AGENT_TERMINAL_ID,
  canReadNativeTerminalHistory,
  type TerminalContinueThreadInput,
  type TerminalSessionSnapshot,
  ThreadTerminalUnavailableError,
  type ThreadTerminalUnavailableReason,
} from "@t3tools/contracts/terminal";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerSettings from "../serverSettings.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import { ThreadsInTerminal } from "./ThreadsInTerminal.ts";

interface PendingReturn {
  readonly thread_id: ThreadId;
  readonly import_id: EventId;
  readonly instance_id: ProviderInstanceId;
  readonly source: string;
  readonly native_id: string;
  readonly cwd: string;
  readonly since_ms: number;
}

export class ThreadTerminalService extends Context.Service<
  ThreadTerminalService,
  {
    /** Ends the thread's own agent process, then continues its conversation in a terminal. */
    readonly continueInTerminal: (
      input: TerminalContinueThreadInput,
    ) => Effect.Effect<TerminalSessionSnapshot, ThreadTerminalUnavailableError>;
    /** Ends the terminal session; succeeds once its process has exited. */
    readonly returnToFox: (
      threadId: ThreadId,
    ) => Effect.Effect<void, ThreadTerminalUnavailableError>;
  }
>()("t3/orchestration-v2/ThreadTerminalService") {}

const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const registry = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
  const runtimePolicy = yield* RuntimePolicy.RuntimePolicyV2;
  const terminals = yield* TerminalManager.TerminalManager;
  const settings = yield* ServerSettings.ServerSettingsService;
  const outbox = yield* EffectOutbox.EffectOutboxV2;
  const eventSink = yield* EventSink.EventSinkV2;
  const ids = yield* IdAllocator.IdAllocatorV2;
  const threadCommands = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const inTerminal = yield* ThreadsInTerminal;
  const scanner = yield* AgentSessionScanner;
  const checkpoints = yield* CheckpointServiceV2;
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  const sql = yield* SqlClient.SqlClient;
  const scope = yield* Scope.Scope;
  const exits = new Map<ThreadId, Deferred.Deferred<void>>();
  const pending = yield* sql<PendingReturn>`SELECT * FROM thread_terminal_returns`;
  for (const { thread_id } of pending) inTerminal.add(thread_id);

  const reconcile = Effect.fn("ThreadTerminalService.reconcile")(function* (threadId: ThreadId) {
    return yield* threadCommands.withLock(
      threadId,
      Effect.gen(function* () {
        const active = exits.get(threadId);
        if (active && !(yield* Deferred.isDone(active))) {
          return yield* Effect.fail("Native program is still running");
        }
        const [record] = yield* sql<PendingReturn>`
        SELECT * FROM thread_terminal_returns WHERE thread_id = ${threadId}
      `;
        if (record === undefined) {
          if (inTerminal.has(threadId)) return yield* Effect.fail("Native program is starting");
          return;
        }
        const history = yield* scanner
          .readNativeHistory({
            source: record.source,
            providerInstanceId: record.instance_id,
            sessionId: record.native_id,
            cwd: record.cwd,
            since: record.since_ms,
          })
          .pipe(Effect.timeout("8 seconds"));
        if (history === null) return yield* Effect.fail("Native history is unavailable");

        const records = yield* orchestrator.getThreadRecords(
          threadId,
          ["runs", "checkpointScopes", "messages", "turnItems"],
          importedUserHistoryFilter,
        );
        const { thread, runs, checkpointScopes } = records;
        const checkpointScope = checkpointScopes.findLast(
          (candidate) => candidate.kind === "root_run" && candidate.cwd === record.cwd,
        );
        if (checkpointScope !== undefined) {
          yield* checkpoints
            .captureBaseline({
              scope: checkpointScope,
              thread,
              ordinalWithinScope: Math.max(0, ...runs.map((run) => run.ordinal)),
              nativeHandoff: true,
            })
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("thread-terminal.baseline-failed", { threadId, cause }),
              ),
            );
        }
        yield* eventSink.write({
          events: [
            ...repairImportedUserMessages(record.source, records),
            ...history.flatMap((message, index) =>
              importedMessageEvents({
                prefix: `native-return:${record.import_id}`,
                threadId,
                index,
                message,
              }),
            ),
          ],
          // The event write and removal of the retry record share a transaction.
          onlyIf: sql`
          DELETE FROM thread_terminal_returns WHERE import_id = ${record.import_id} RETURNING 1
        `.pipe(
            Effect.map((rows) => rows.length !== 0),
            Effect.orDie,
          ),
        });
        exits.delete(threadId);
        inTerminal.delete(threadId);
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.fail(
            new ThreadTerminalUnavailableError({ threadId, reason: "history-unavailable", cause }),
          ),
        ),
      ),
    );
  });

  const reconcileInBackground = (threadId: ThreadId) =>
    reconcile(threadId).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("thread-terminal.reconcile-failed", { threadId, cause }),
      ),
      Effect.forkIn(scope),
      Effect.asVoid,
    );
  yield* Effect.forEach(pending, ({ thread_id }) => reconcileInBackground(thread_id), {
    discard: true,
  });

  const continueInTerminal: ThreadTerminalService["Service"]["continueInTerminal"] = Effect.fn(
    "ThreadTerminalService.continueInTerminal",
  )(function* (input) {
    const { threadId } = input;
    const unavailable = (reason: ThreadTerminalUnavailableReason, cause?: unknown) =>
      new ThreadTerminalUnavailableError({
        threadId,
        reason,
        ...(cause === undefined ? {} : { cause }),
      });
    const failed = Effect.mapError((cause: unknown) => unavailable("start-failed", cause));

    const readIdleThread = Effect.gen(function* () {
      const records = yield* orchestrator
        .getThreadRecords(threadId, ["runs", "runtimeRequests", "providerThreads"])
        .pipe(failed);
      if (Orchestrator.threadHasUnfinishedWork(records)) return yield* unavailable("turn-running");
      const { rollbackRequestId } = records.thread;
      const effects =
        rollbackRequestId === undefined
          ? []
          : yield* outbox.listByCommandId(rollbackRequestId).pipe(failed);
      if (effects.some(({ status }) => status === "pending" || status === "running")) {
        return yield* unavailable("turn-running");
      }
      return records;
    });

    // Under the thread lock no run can start between the check and the claim. Later ones find it.
    yield* threadCommands.withLock(
      threadId,
      Effect.gen(function* () {
        if (inTerminal.has(threadId)) return yield* unavailable("already-open");
        yield* readIdleThread;
        inTerminal.add(threadId);
      }),
    );

    const done = yield* Deferred.make<void>();
    let started = false;
    let recorded = false;
    const release = () => {
      exits.delete(threadId);
      inTerminal.delete(threadId);
      Deferred.doneUnsafe(done, Effect.void);
    };

    return yield* Effect.gen(function* () {
      const { thread, runs, providerThreads } = yield* readIdleThread;
      const providerThread = providerThreads.find(({ id }) => id === thread.activeProviderThreadId);
      const instanceId = thread.modelSelection.instanceId;
      const adapter = yield* registry.get(instanceId).pipe(failed);
      if (
        adapter.terminalCommand === undefined ||
        (providerThread && !canReadNativeTerminalHistory(providerThread.driver))
      )
        return yield* unavailable("unsupported");
      if (
        thread.deletedAt !== null ||
        providerThread?.nativeThreadRef?.nativeId == null ||
        providerThread.providerInstanceId !== instanceId ||
        (runs.length === 0 && thread.historyOrigin !== "v1_import")
      ) {
        return yield* unavailable("no-session");
      }
      const policy = yield* runtimePolicy
        .resolve({ thread, modelSelection: thread.modelSelection })
        .pipe(failed);
      if (policy.cwd === null) return yield* unavailable("unsupported");
      if (policy.maxRuntimeMode !== undefined && policy.maxRuntimeMode !== "full-access") {
        return yield* unavailable("managed-policy");
      }
      const instance = (yield* settings.getSettings.pipe(failed)).providerInstances[instanceId];
      if (
        Object.keys(policy.environment ?? {}).length > 0 ||
        (instance?.environment ?? []).some(({ value }) => typeof value !== "string")
      ) {
        return yield* unavailable("stored-credentials");
      }

      if (providerThread.providerSessionId !== null) {
        const outcome = yield* sessions
          .releaseIfUnused({
            providerSessionId: providerThread.providerSessionId,
            detail: "The conversation continues in the terminal.",
          })
          .pipe(failed);
        if (outcome !== "released") return yield* unavailable(outcome);
      }
      const { env, ...command } = yield* adapter.terminalCommand({
        threadId,
        providerThread,
        modelSelection:
          input.modelSelection?.instanceId === instanceId
            ? input.modelSelection
            : thread.modelSelection,
        runtimePolicy: policy,
      });
      const nativeId = providerThread.nativeThreadRef.nativeId;
      const openedAt = yield* DateTime.now;
      const importId = yield* ids.allocate.event({ threadId }).pipe(failed);
      const cwd = policy.cwd;
      exits.set(threadId, done);
      yield* sql`
        INSERT INTO thread_terminal_returns
          (thread_id, import_id, instance_id, source, native_id, cwd, since_ms)
        VALUES (${threadId}, ${importId}, ${instanceId}, ${providerThread.driver}, ${nativeId}, ${cwd},
          ${DateTime.toEpochMillis(openedAt)})
      `.pipe(failed);
      recorded = true;
      const snapshot = yield* terminals
        .open(
          {
            threadId,
            terminalId: AGENT_TERMINAL_ID,
            cwd: policy.cwd,
            worktreePath: thread.worktreePath,
            providerInstanceId: instanceId,
            env,
            ...(input.cols === undefined ? {} : { cols: input.cols }),
            ...(input.rows === undefined ? {} : { rows: input.rows }),
          },
          {
            command: {
              ...command,
              onExit: () => {
                if (!Deferred.doneUnsafe(done, Effect.void)) return;
                started = true;
                runFork(reconcileInBackground(threadId));
              },
            },
          },
        )
        .pipe(failed);
      if (snapshot.status === "error") return snapshot;
      started = true;
      return snapshot;
    }).pipe(
      Effect.ensuring(
        Effect.suspend(() =>
          started
            ? Effect.void
            : (recorded
                ? sql`DELETE FROM thread_terminal_returns WHERE thread_id = ${threadId}`.pipe(
                    Effect.orDie,
                  )
                : Effect.void
              ).pipe(Effect.andThen(Effect.sync(release))),
        ),
      ),
    );
  }, Effect.uninterruptible);

  const returnToFox: ThreadTerminalService["Service"]["returnToFox"] = Effect.fn(
    "ThreadTerminalService.returnToFox",
  )(function* (threadId) {
    const exited = exits.get(threadId);
    if (exited !== undefined && !(yield* Deferred.isDone(exited))) {
      yield* terminals.close({ threadId, terminalId: AGENT_TERMINAL_ID, onlyIfIdle: true }).pipe(
        Effect.mapError(
          (cause) =>
            new ThreadTerminalUnavailableError({
              threadId,
              reason: cause._tag === "TerminalProgramBusyError" ? "turn-running" : "still-closing",
              cause,
            }),
        ),
      );
      const done = yield* Deferred.await(exited).pipe(Effect.timeoutOption("15 seconds"));
      if (Option.isNone(done)) {
        return yield* new ThreadTerminalUnavailableError({ threadId, reason: "still-closing" });
      }
    }
    if (inTerminal.has(threadId)) yield* reconcile(threadId);
  });

  return ThreadTerminalService.of({ continueInTerminal, returnToFox });
});

export const layer = Layer.effect(ThreadTerminalService, make);
