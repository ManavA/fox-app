import { mSource } from "gt-react";
import { expect, it } from "vite-plus/test";

import { gitActionFailureTitle } from "./gitActionFailure";
import { notChangedText } from "./pullRequest/pullRequestFailure";

it("names the git action that failed, in the words of the host", () => {
  expect(gitActionFailureTitle("push", "pr", mSource)).toBe("Could not push");
  expect(gitActionFailureTitle("create_pr", "mr", mSource)).toBe(
    "Could not create the merge request",
  );
  expect(gitActionFailureTitle("commit_push_pr", "pr", mSource)).toBe(
    "Could not finish commit, push and pull request",
  );
});

it("says what a failed comment left undone", () => {
  expect(notChangedText("close", "mr", mSource)).toBe("The merge request was not closed.");
});
