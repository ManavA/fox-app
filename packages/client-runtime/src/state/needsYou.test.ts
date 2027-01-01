import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import { needsYouReason, needsYouSince, type NeedsYouThread } from "./needsYou.ts";

const at = "2026-01-01T10:00:00Z";
const later = "2026-01-01T11:00:00Z";
const run = (status: string) =>
  ({ runId: "run-1", status, completedAt: at }) as unknown as NeedsYouThread["latestRun"];
const runtime = (status: string, extra: object = {}) =>
  ({ status, activeRunId: null, updatedAt: at, ...extra }) as unknown as NeedsYouThread["runtime"];
const thread = (overrides: Partial<NeedsYouThread> = {}): NeedsYouThread => ({
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  pendingSubagentRequest: null,
  runtime: null,
  latestRun: null,
  remoteWorking: false,
  ...overrides,
});
const plan = {
  interactionMode: "plan",
  hasActionableProposedPlan: true,
  latestRun: run("completed"),
} as const;
const limited = runtime("failed", { lastErrorClass: "usage_limit" });

it.each<[string, Partial<NeedsYouThread>, string | null]>([
  ["a finished plan", plan, "plan"],
  ["a plan that was put away", { ...plan, settledOverride: "settled" }, null],
  ["a plan while the next turn runs", { ...plan, latestRun: run("running") }, null],
  ["a snoozed plan", { ...plan, snoozedUntil: later, snoozedAt: at }, null],
  [
    "an approval in a put away chat",
    { hasPendingApprovals: true, settledOverride: "settled" },
    "permission",
  ],
  ["a guest", { pendingGuestMessageCount: 1 }, "guest"],
  ["a usage limit", { runtime: limited }, "limit"],
  ["an error without a run", { runtime: runtime("failed") }, "failed"],
  ["the same error, seen", { runtime: runtime("failed"), lastVisitedAt: later }, null],
  ["a finished run", { latestRun: run("completed") }, null],
])("decides about %s", (_, input, reason) => {
  expect(needsYouReason(thread(input), { now: "2026-01-01T10:30:00Z" })).toBe(reason);
});

it("puts a comparison and a goal below what an agent asks", () => {
  const input = { now: later, raceStatus: "choose", goalNeedsPerson: true } as const;
  expect(needsYouReason(thread(), input)).toBe("choice");
  expect(needsYouReason(thread(), { ...input, raceStatus: undefined })).toBe("goal");
  expect(needsYouReason(thread({ hasPendingUserInput: true }), input)).toBe("question");
  expect(
    needsYouReason(thread({ runtime: runtime("failed") }), { ...input, raceStatus: "working" }),
  ).toBeNull();
});

it("counts the wait from the request, then from the end of the run", () => {
  const ended = { latestRun: run("completed"), updatedAt: later };
  expect(needsYouSince(ended)).toBe(Date.parse(at));
  const createdAt = DateTime.makeUnsafe(later);
  expect(
    needsYouSince({
      ...ended,
      hasPendingApprovals: true,
      source: { pendingRuntimeRequest: { createdAt } as never },
    }),
  ).toBe(Date.parse(later));
});
