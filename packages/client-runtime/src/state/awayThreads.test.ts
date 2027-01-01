import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";
import { advanceFoxActivity, awayThreadCandidate, selectAwayThreads } from "./awayThreads.ts";

import type { EnvironmentThreadShell } from "./models.ts";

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

it.each([undefined, null, "failing", "pending", "passing"] as const)(
  "requires passing checks for away summary readiness (%s)",
  (checksState) => {
    const shell: Pick<EnvironmentThreadShell, "pullRequests"> = {
      pullRequests: [
        {
          source: "manual",
          host: "example.com",
          repository: "example/repo",
          number: 1,
          url: "https://example.com/example/repo/pull/1",
          linkedAt: during,
          stack: null,
          snapshot: {
            state: "open",
            isDraft: false,
            mergeability: "mergeable",
            title: "Review changes",
            headBranch: "change",
            baseBranch: "main",
            updatedAt: during,
            syncedAt: during,
            ...(checksState !== undefined ? { checksState } : {}),
          },
        },
      ],
    };
    const source: Partial<EnvironmentThreadShell["source"]> = { pendingRuntimeRequest: null };
    const input = { ...shell, source: source as EnvironmentThreadShell["source"] };
    expect(awayThreadCandidate(input as EnvironmentThreadShell, "chat").readyToMerge).toBe(
      checksState === "passing",
    );
  },
);

it.each([-2, 2])("follows the computer's clock when this device is %i hours off", (hours) => {
  const clockOffsetMs = -hours * 60 * 60_000;
  const window = { since: start - clockOffsetMs, until: returnAt - clockOffsetMs };
  const shown = (visitedAt: string | undefined, requestedAt: string) =>
    selectAwayThreads([{ key: "chat", clockOffsetMs, requestedAt, visitedAt }], window);
  const [request] = shown(undefined, during);
  expect(request?.at).toBe(Date.parse(during));
  const acknowledged = DateTime.formatIso(DateTime.makeUnsafe(request!.at));
  expect(shown(acknowledged, during)).toEqual([]);
  expect(shown(acknowledged, "2026-12-27T12:20:00Z")).toHaveLength(1);
});

it("starts over after the device clock was set back", () => {
  const ahead = advanceFoxActivity(null, start + 2 * 60 * 60_000);
  expect(advanceFoxActivity(ahead, start)).toEqual({ lastUsedAt: start, window: null });
  expect(advanceFoxActivity(ahead, ahead.lastUsedAt - 1_000)).toBe(ahead);
});
