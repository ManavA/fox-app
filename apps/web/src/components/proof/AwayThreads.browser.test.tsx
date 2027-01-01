import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { AwayThreadsList } from "./AwayThreads";
import { useFoxActivity, useTrackFoxActivity } from "./foxActivity";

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
  expect(open).toHaveBeenCalledWith(expect.objectContaining({ threadRef, at: 1 }));
  await screen.rerender(<AwayThreadsList entries={[]} onOpen={open} />);
  await expect
    .element(screen.getByRole("heading", { name: "While you were away" }))
    .not.toBeInTheDocument();
});

it("uses the activity saved by another window before recording focus", async () => {
  function Tracker() {
    useTrackFoxActivity(window);
    return null;
  }

  const key = "t3code:fox-activity:v1";
  const prior = useFoxActivity.getState();
  const saved = window.localStorage.getItem(key);
  try {
    await using _screen = await render(<Tracker />);
    const now = 60 * 60_000;
    using _clock = vi.spyOn(Date, "now").mockReturnValue(now);
    useFoxActivity.setState({ activity: { lastUsedAt: 1, window: null } });
    window.localStorage.setItem(
      key,
      JSON.stringify({
        state: { activity: { lastUsedAt: now - 1_000, window: null } },
        version: 0,
      }),
    );
    window.dispatchEvent(new Event("focus"));
    expect(useFoxActivity.getState().activity).toEqual({ lastUsedAt: now, window: null });
  } finally {
    useFoxActivity.setState(prior);
    if (saved === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, saved);
  }
});
