import { type ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import {
  AGENT_TERMINAL_ID,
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

export const RETURNED_FROM_TERMINAL_NOTICE =
  "This conversation was open in the terminal. The agent remembers what was said there, but those messages are not shown in this thread.";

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
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  const exits = new Map<ThreadId, Deferred.Deferred<void>>();

  const announceReturn = Effect.fn("ThreadTerminalService.announceReturn")(
    function* (threadId: ThreadId) {
      const now = yield* DateTime.now;
      const id = yield* ids.allocate.event({ threadId });
      yield* eventSink.write({
        events: [
          {
            id,
            type: "turn-item.updated",
            threadId,
            occurredAt: now,
            payload: {
              id: TurnItemId.make(`returned-from-terminal:${id}`),
              threadId,
              runId: null,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              // EventSink allocates the real position.
              ordinal: 0,
              status: "completed",
              title: null,
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              type: "system_notice",
              message: RETURNED_FROM_TERMINAL_NOTICE,
            },
          },
        ],
      });
    },
    (effect, threadId) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("thread-terminal.return-notice-failed", { threadId, cause }),
        ),
      ),
  );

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

    const exited = yield* Deferred.make<void>();
    let started = false;
    const release = () => {
      exits.delete(threadId);
      inTerminal.delete(threadId);
      Deferred.doneUnsafe(exited, Effect.void);
    };

    return yield* Effect.gen(function* () {
      const { thread, runs, providerThreads } = yield* readIdleThread;
      const providerThread = providerThreads.find(({ id }) => id === thread.activeProviderThreadId);
      const instanceId = thread.modelSelection.instanceId;
      const adapter = yield* registry.get(instanceId).pipe(failed);
      if (adapter.terminalCommand === undefined) return yield* unavailable("unsupported");
      if (
        thread.deletedAt !== null ||
        providerThread?.nativeThreadRef == null ||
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
        modelSelection: thread.modelSelection,
        runtimePolicy: policy,
      });
      exits.set(threadId, exited);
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
                started = true;
                release();
                runFork(announceReturn(threadId));
              },
            },
          },
        )
        .pipe(failed);
      if (snapshot.status === "error") return yield* unavailable("start-failed", snapshot.error);
      started = true;
      return snapshot;
    }).pipe(
      // Once the process runs, only its exit frees the thread.
      Effect.ensuring(Effect.sync(() => started || release())),
    );
  }, Effect.uninterruptible);

  const returnToFox: ThreadTerminalService["Service"]["returnToFox"] = Effect.fn(
    "ThreadTerminalService.returnToFox",
  )(function* (threadId) {
    const exited = exits.get(threadId);
    if (exited === undefined) return;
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
  });

  return ThreadTerminalService.of({ continueInTerminal, returnToFox });
});

export const layer = Layer.effect(ThreadTerminalService, make);
