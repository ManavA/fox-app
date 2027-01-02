import { latestRootProviderFailure } from "@t3tools/shared/orchestrationV2ThreadError";
import {
  OUTAGE_RETRY_MINUTES,
  type OrchestrationV2ProviderFailure,
  type OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";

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
