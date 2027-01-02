import {
  latestExecutedRun,
  latestRootProviderFailure,
} from "@t3tools/shared/orchestrationV2ThreadError";
import {
  isDelegatedAppThread,
  OUTAGE_RETRY_MINUTES,
  type OrchestrationV2AppThread,
  type OrchestrationV2ProviderFailure,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";

const OUTAGE_CODES = new Set([
  "serverOverloaded",
  "internalServerError",
  "httpConnectionFailed",
  "responseStreamConnectionFailed",
  "responseStreamDisconnected",
]);

/** Claude reports these without an HTTP status. */
const LOST_CONNECTION =
  /\b(?:connect|connection|overloaded|timed out|no response|server error|(?:can't|cannot) reach)\b/i;

/** Sign-in, credit, limit and bad-request failures come back however often they are tried. */
function isServiceOutage(failure: OrchestrationV2ProviderFailure | null): boolean {
  if (failure?.class !== "provider_error" && failure?.class !== "transport_error") return false;
  const code = failure.code ?? "";
  return (
    OUTAGE_CODES.has(code) ||
    /^api_error_5\d\d$/.test(code) ||
    (code === "api_error" && LOST_CONNECTION.test(failure.message))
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

/** Whether Fox will try the last turn again by itself. */
export function awaitsOutageRetry({
  thread,
  runs,
  turnItems,
}: {
  readonly thread: Pick<
    OrchestrationV2AppThread,
    | "archivedAt"
    | "deletedAt"
    | "delegatedFrom"
    | "lineage"
    | "providerInstanceId"
    | "settledOverride"
  >;
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
}): boolean {
  const run = latestExecutedRun(runs);
  return (
    run !== null &&
    thread.providerInstanceId === run.providerInstanceId &&
    thread.archivedAt === null &&
    thread.deletedAt === null &&
    thread.settledOverride !== "settled" &&
    !isDelegatedAppThread(thread) &&
    !turnItems.some((item) => item.type === "run_interrupt_request" && item.runId === run.id) &&
    outageRetryAttempt(run, runs, turnItems) !== null
  );
}
