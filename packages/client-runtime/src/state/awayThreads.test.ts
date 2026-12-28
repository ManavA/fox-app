import { expect, it } from "vite-plus/test";
import { advanceFoxActivity, selectAwayThreads } from "./awayThreads.ts";

const start = Date.parse("2026-12-27T12:00:00Z");
const returnAt = start + 30 * 60_000;
const during = "2026-12-27T12:15:00Z";

it("opens an away window only after at least 30 minutes without activity", () => {
  const initial = advanceFoxActivity(null, start);
  expect(advanceFoxActivity(initial, returnAt - 1).window).toBeNull();
  const resumed = advanceFoxActivity(initial, returnAt);
  expect(resumed.window).toEqual({ since: start, until: returnAt });
  expect(advanceFoxActivity(resumed, returnAt + 100).window).toBe(resumed.window);
  expect(advanceFoxActivity(null, returnAt).window).toBeNull();
});

it("shows the latest unseen event in the away window once per chat", () => {
  expect(
    selectAwayThreads(
      [
        { key: "done", completedAt: during },
        { key: "failed", completedAt: during, failed: true },
        { key: "asked", requestedAt: "2026-12-27T12:20:00Z", completedAt: during },
        { key: "ready", completedAt: during, readyToMerge: true },
        { key: "seen", completedAt: during, visitedAt: during },
        { key: "late", completedAt: "2026-12-27T12:31:00Z" },
        { key: "early", completedAt: "2026-12-27T11:59:00Z" },
      ],
      { since: start, until: returnAt },
    ).map(({ key, status }) => [key, status]),
  ).toEqual([
    ["asked", "answer"],
    ["done", "done"],
    ["failed", "failed"],
    ["ready", "ready"],
  ]);
});
