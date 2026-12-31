import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { ReviewPartError } from "@t3tools/contracts/reviewOrder";
import * as Schema from "effect/Schema";
import { type M, msg } from "gt-react";

const isPartError = Schema.is(ReviewPartError);

const reasons = {
  changed: msg("The file changed at this place. Nothing was written."),
  "not-found": msg("This part is no longer in the change."),
  failed: msg("The change could not be read or written."),
} satisfies Record<ReviewPartError["reason"], string>;

/** Why a part was not undone, restored or marked. */
export function partFailureText(
  result: Parameters<typeof squashAtomCommandFailure>[0],
  m: M,
): string {
  const error = squashAtomCommandFailure(result);
  return (
    (isPartError(error) ? m(reasons[error.reason]) : thrownErrorMessage(error, m)) ||
    m(msg("Please try again."))
  );
}
