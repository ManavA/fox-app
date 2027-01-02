import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { PullRequestCheckReason } from "./pullRequestPresentation";

it("says that the merge waits for a check that has not started for a long time", async () => {
  const show = (updatedAt: string) => (
    <PullRequestCheckReason check={{ unreported: true }} updatedAt={updatedAt} />
  );
  await using screen = await render(show("2999-01-01T10:00:00Z"));
  expect(screen.container.textContent).toBe("");
  await screen.rerender(show("2026-01-01T10:00:00Z"));
  expect(screen.container.textContent).toBe(
    " has not started for a long time, and the merge waits for it",
  );
});
