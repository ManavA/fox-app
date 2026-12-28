import { resolveAtUsageLimit } from "@t3tools/contracts/settings";
import { CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import { LIMIT_CONTINUATION_PROMPT, limitContinuationChoices } from "@t3tools/shared/usageLimits";
import * as Option from "effect/Option";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import * as DueHint from "../scheduling/DueHint.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import { routineSpan } from "@t3tools/shared/observability";
import { limitRecoveryCommand } from "./usageLimitRecovery.ts";

// Events that can make a thread a candidate or change its command; streaming items cannot.
const affectsLimitRecovery = (event: OrchestrationV2DomainEvent) =>
  event.type.startsWith("thread.") ||
  event.type === "run.created" ||
  event.type === "run.updated" ||
  event.type === "runtime-request.updated" ||
  event.type.startsWith("provider-session.") ||
  (event.type === "turn-item.updated" && event.payload.type === "error");

const makeSweep = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const providerRegistry = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
  const due = DueHint.make();
  if (Option.isSome(providerRegistry)) {
    yield* forkParked(
      Stream.runForEach(providerRegistry.value.streamChanges, () => due.invalidate),
    );
  }
  yield* forkParked(
    Stream.runForEach(orchestrator.streamReactorEvents("withTurnItems"), (event) =>
      affectsLimitRecovery(event) ? due.invalidate : Effect.void,
    ),
  );
  yield* forkParked(Stream.runForEach(settings.streamChanges, () => due.invalidate));
  return Effect.fn("UsageLimitRecoveryWorker.sweep", { attributes: routineSpan })(function* () {
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    if (yield* due.isIdle(nowMs)) return;
    const readVersion = yield* due.version;
    const preferences = yield* settings.getSettings;
    const atUsageLimit = resolveAtUsageLimit(preferences);
    const autoResume = atUsageLimit === "wait";
    const snooze = preferences.atUsageLimit === undefined && preferences.snoozeLimitedThreads;
    const candidates = yield* projections.getLimitRecoveryCandidates({
      now,
      autoResume,
      snooze,
    });
    let acted = false;
    for (const thread of candidates) {
      const command = limitRecoveryCommand(thread, autoResume, nowMs, snooze);
      if (command === null) continue;
      acted = true;
      yield* Effect.gen(function* () {
        if (command.type === "thread.metadata.update" && command.limitRecovery != null) {
          yield* orchestrator.autoArmLimitRecovery({
            commandId: command.commandId,
            threadId: command.threadId,
            limitRecovery: command.limitRecovery,
          });
        } else {
          yield* threads.dispatch(command);
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.limit-recovery.dispatch-failed", {
            threadId: thread.id,
            cause,
          }),
        ),
      );
    }
    // A sweep that acted, or failed to, re-checks on the next tick.
    if (atUsageLimit === "continue" && Option.isSome(providerRegistry)) {
      const limited = yield* projections.getLimitRecoveryCandidates({
        now,
        autoResume: false,
        snooze: false,
        activeLimitsOnly: true,
      });
      const providers = yield* providerRegistry.value.getProviders;
      const unavailable = new Set(limited.map((thread) => thread.providerInstanceId));
      for (const thread of limited) {
        if (
          thread.archivedAt !== null ||
          thread.settledOverride === "settled" ||
          thread.latestRunId === null ||
          thread.limitRecovery?.runId === thread.latestRunId
        )
          continue;
        const shell = yield* threads
          .getThreadShell(thread.id)
          .pipe(Effect.orElseSucceed(() => null));
        if (
          shell === null ||
          shell.latestRunId !== thread.latestRunId ||
          shell.pendingRuntimeRequest !== null
        )
          continue;
        const selection = limitContinuationChoices(
          providers,
          thread.providerInstanceId,
          nowMs,
          shell,
        ).find((candidate) => !unavailable.has(candidate.instanceId));
        if (selection === undefined) continue;
        const identity = `limit-switch:${thread.id}:${thread.latestRunId}:${selection.instanceId}`;
        yield* threads
          .dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(identity),
            messageId: MessageId.make(identity),
            threadId: thread.id,
            manualContinuationOfRunId: thread.latestRunId,
            modelSelection: selection,
            text: LIMIT_CONTINUATION_PROMPT,
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "agent",
            creationSource: "server",
          })
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("orchestration-v2.limit-recovery.switch-failed", {
                threadId: thread.id,
                cause,
              }),
            ),
          );
      }
    }
    if (acted) return;
    const wakeAt = yield* projections.getLimitRecoveryWakeAt(now);
    yield* due.record(readVersion, wakeAt ?? Infinity, nowMs);
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sweep = yield* makeSweep;
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register("usage-limit-recovery", sweep());
  }),
);
