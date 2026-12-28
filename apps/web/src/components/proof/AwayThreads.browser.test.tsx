import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { AwayThreadsList } from "./AwayThreads";

it("shows a single line that opens the chat and hides the list when empty", async () => {
  const open = vi.fn();
  const threadRef = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };
  await using screen = await render(
    <AwayThreadsList
      entries={[{ key: "thread", threadRef, title: "Fix menu", at: 1, status: "answer" }]}
      onOpen={open}
    />,
  );
  await expect.element(screen.getByRole("heading", { name: "While you were away" })).toBeVisible();
  await screen.getByRole("button", { name: /Fix menu.*Needs an answer/ }).click();
  expect(open).toHaveBeenCalledWith(threadRef);
  await screen.rerender(<AwayThreadsList entries={[]} onOpen={open} />);
  await expect
    .element(screen.getByRole("heading", { name: "While you were away" }))
    .not.toBeInTheDocument();
});
