import type { GitStackedAction } from "@t3tools/contracts/git";
import { msg, select } from "gt-react";

import type { MessageResolver } from "../i18n/messages";

/** A combined action can fail after its first step worked, so it says that it did not finish. */
export function gitActionFailureTitle(
  action: GitStackedAction,
  term: string,
  m: MessageResolver,
): string {
  switch (action) {
    case "commit":
      return m(msg("Could not commit"));
    case "push":
      return m(msg("Could not push"));
    case "commit_push":
      return m(msg("Could not finish commit and push"));
    case "create_pr":
      return m(
        msg`${select(
          { term },
          {
            mr: "Could not create the merge request",
            cr: "Could not create the change request",
            other: "Could not create the pull request",
          },
        )}`,
      );
    case "commit_push_pr":
      return m(
        msg`${select(
          { term },
          {
            mr: "Could not finish commit, push and merge request",
            cr: "Could not finish commit, push and change request",
            other: "Could not finish commit, push and pull request",
          },
        )}`,
      );
  }
}
