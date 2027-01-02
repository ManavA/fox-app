import {
  latestExecutedRun,
  latestRootProviderFailure,
} from "@t3tools/shared/orchestrationV2ThreadError";
import { CommandId, MessageId, type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  OUTAGE_RETRY_MINUTES,
  type OrchestrationV2ProviderFailure,
  type OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";

import * as ThreadManagementService from "./ThreadManagementService.ts";

const OUTAGE_CODES = new Set([
  "serverOverloaded",
  "internalServerError",
  "httpConnectionFailed",
  "responseStreamConnectionFailed",
  "responseStreamDisconnected",
]);

/** Sign-in, credit, limit and bad-request failures come back however often they are tried. */
function isServiceOutage(failure: OrchestrationV2ProviderFailure | null): boolean {
  if (failure?.class !== "provider_error" && failure?.class !== "transport_error") return false;
  const code = failure.code ?? "";
  return (
    OUTAGE_CODES.has(code) ||
    /^api_error_5\d\d$/.test(code) ||
    (code === "api_error" && /\b(?:connection|overloaded|timed out)\b/i.test(failure.message))
  );
}

/** Counts the failed tries in a row, or null when the run must not be tried again. */
export function outageRetryAttempt(
  run: OrchestrationV2Run,
  runs: ReadonlyArray<OrchestrationV2Run>,
  turnItems: Parameters<typeof latestRootProviderFailure>[1],
): number | null {
  let attempt = 0;
  for (
    let current: OrchestrationV2Run | undefined = run;
    current !== undefined && isServiceOutage(latestRootProviderFailure(current, turnItems));
    current = runs.find(({ id }) => id === current?.manualContinuationOfRunId)
  )
    attempt += 1;
  return attempt === 0 || attempt > OUTAGE_RETRY_MINUTES.length ? null : attempt;
}

/** A new message, Archive or Settle since the failure ends the waiting. */
export const continueAfterOutage = Effect.fn("ProviderOutageRetry.continueAfterOutage")(function* (
  threadId: ThreadId,
  sourceRunId: RunId,
) {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const { thread, runs, runtimeRequests } = yield* threads.getThreadRecords(threadId, [
    "runs",
    "runtimeRequests",
  ]);
  const source = latestExecutedRun(runs);
  if (
    source?.id !== sourceRunId ||
    thread.providerInstanceId !== source.providerInstanceId ||
    thread.archivedAt !== null ||
    thread.deletedAt !== null ||
    thread.settledOverride === "settled" ||
    runtimeRequests.some(({ status }) => status === "pending")
  )
    return;
  const identity = `outage-retry:${sourceRunId}`;
  yield* threads.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make(identity),
    messageId: MessageId.make(identity),
    threadId,
    manualContinuationOfRunId: sourceRunId,
    modelSelection: source.modelSelection,
    text: "",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "agent",
    creationSource: "server",
  });
  if (runs.some((run) => run.status === "queued" && run.queueHeldReason === "failed")) {
    yield* threads.dispatch({
      type: "queue.resume",
      commandId: CommandId.make(`${identity}:queue`),
      threadId,
    });
  }
});
