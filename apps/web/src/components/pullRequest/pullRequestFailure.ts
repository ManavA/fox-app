import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { msg, select } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import { toastManager } from "../ui/toast";
import type { ChangeRequestTermKind } from "./changeRequestTerm";
import { readableFailure } from "./pullRequestDetail.logic";

type Failure = Extract<AtomCommandResult<unknown, unknown>, { readonly _tag: "Failure" }>;

/** Says what failed, the host's reason, and what was therefore left undone. */
export function showPullRequestFailure(
  failure: Failure,
  title: string,
  m: MessageResolver,
  consequence?: string,
) {
  if (isAtomCommandInterrupted(failure)) return;
  const reason = readableFailure(squashAtomCommandFailure(failure), m(msg("Try again.")));
  toastManager.add({
    type: "error",
    title,
    description: [reason, consequence].filter(Boolean).join(" "),
  });
}

/** What a failed comment left undone, in the words of the host. */
export function notChangedText(
  action: "close" | "reopen",
  term: ChangeRequestTermKind,
  m: MessageResolver,
): string {
  return action === "close"
    ? m(
        msg`${select({ term }, { mr: "The merge request was not closed.", cr: "The change request was not closed.", other: "The pull request was not closed." })}`,
      )
    : m(
        msg`${select({ term }, { mr: "The merge request was not reopened.", cr: "The change request was not reopened.", other: "The pull request was not reopened." })}`,
      );
}
