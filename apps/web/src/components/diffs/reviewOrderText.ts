import type { ReviewPart, ReviewPartReason } from "@t3tools/contracts/reviewOrder";
import { part, plural, useGT } from "gt-react";

type Translate = ReturnType<typeof useGT>;

/** Null for a reason that this client does not know. */
export function reviewReasonText(gt: Translate, reason: ReviewPartReason): string | null {
  const { detail = "", count = 0 } = reason;
  switch (reason.kind) {
    case "check-removed":
      return gt`Check removed: ${{ word: detail }}`;
    case "comparison":
      return gt`Condition changed: ${{ change: detail }}`;
    case "untouched-caller":
      return gt`${plural(
        { count },
        {
          one: part`${{ count }} caller not changed`,
          other: part`${{ count }} callers not changed`,
        },
      )}`;
    case "named-elsewhere":
      return gt`${plural(
        { count },
        {
          one: part`Named in ${{ count }} other place`,
          other: part`Named in ${{ count }} other places`,
        },
      )}`;
    case "call-changed":
      return gt`Other call: ${{ change: detail }}`;
    case "value-changed":
      return gt`Value changed: ${{ change: detail }}`;
    case "deletes":
      return gt`Deletes data: ${{ word: detail }}`;
    case "permission":
      return gt`Permission code`;
    case "payment":
      return gt`Payment code`;
    case "data-format":
      return gt`Data format`;
    case "test-off":
      return gt`Test turned off`;
    case "no-test":
      return gt`No test reaches it`;
    case "no-test-named":
      return gt`No test names it`;
    case "removed":
      return gt`Code removed`;
    case "interface":
      return gt`Interface changed`;
    case "often-fixed":
      return gt`Often fixed before`;
    case "many-callers":
      return gt`${plural(
        { count },
        { one: part`${{ count }} caller`, other: part`${{ count }} callers` },
      )}`;
    case "text-changed":
      return gt`Text changed`;
    case "lock-alone":
      return gt`Lock file without its manifest`;
    default:
      return null;
  }
}

/** Why a program could call the part mechanical. */
export function reviewProofText(gt: Translate, reviewed: ReviewPart): string {
  const { proof = "", kind, additions, deletions } = reviewed;
  if (kind === "moved") {
    return additions === 0 && deletions > 0
      ? gt`Moved to ${{ path: proof }}, same text`
      : gt`Moved from ${{ path: proof }}, same text`;
  }
  if (kind === "renamed") return gt`Only the name differs: ${{ names: proof }}`;
  if (kind === "format") return gt`Only spacing differs`;
  return proof === "" ? gt`Generated file` : gt`Lock file, ${{ path: proof }} changed too`;
}
