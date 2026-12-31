import { ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { Goal } from "@t3tools/contracts/goal";
import { expect, it } from "vite-plus/test";

import {
  awayGoals,
  goalClockStart,
  goalMessageText,
  goalNeedsPerson,
  goalState,
  proofWithGoalChecks,
} from "./goals.ts";

const goal = (fields: Partial<Goal> = {}): Goal => ({
  goalId: "goal",
  threadId: ThreadId.make("chat"),
  projectId: ProjectId.make("project"),
  text: "Make it work",
  checks: [],
  limits: {},
  otherAgent: false,
  status: "working",
  stopReason: null,
  missing: [],
  needsYou: false,
  held: false,
  turns: 1,
  tokens: null,
  workedMs: 5_000,
  workingSince: null,
  results: [],
  changedSince: false,
  review: null,
  editedTests: [],
  createdAt: "2026-12-30T10:00:00.000Z",
  updatedAt: "2026-12-30T10:00:00.000Z",
  endedAt: null,
  ...fields,
});

it("tells the agent what decides the goal", () => {
  expect(goalMessageText("Fix it", [])).toBe("Fix it");
  expect(
    goalMessageText("Fix it", [
      { type: "command", command: "npm test" },
      { type: "page", url: "http://localhost:3000", text: "Welcome" },
    ]),
  ).toBe('Fix it\n\nDone when:\n- `npm test` passes\n- http://localhost:3000 shows "Welcome"');
});

it("never shows an old proof as reached", () => {
  expect(goalState(goal({ status: "reached" }))).toBe("reached");
  expect(goalState(goal({ status: "reached", changedSince: true }))).toBe("changed-since");
  expect(goalState(goal({ status: "reached", rechecking: true }))).toBe("rechecking");
  expect(goalState(goal({ status: "working", needsYou: true }))).toBe("needs-you");
  expect(goalState(goal({ status: "paused", held: true }))).toBe("paused");
});

it("counts only working time", () => {
  expect(goalClockStart(goal())).toBeNull();
  expect(goalClockStart(goal({ workingSince: "2026-12-30T10:00:10.000Z" }))).toBe(
    Date.parse("2026-12-30T10:00:05.000Z"),
  );
});

it("lists goals that ended while the person was away, and every open one", () => {
  const window = {
    since: Date.parse("2026-12-30T10:00:00.000Z"),
    until: Date.parse("2026-12-30T12:00:00.000Z"),
  };
  const shown = awayGoals(
    new Map([
      ["open", goal()],
      ["ended", goal({ status: "reached", endedAt: "2026-12-30T11:00:00.000Z" })],
      ["before", goal({ status: "stopped", endedAt: "2026-12-30T09:00:00.000Z" })],
    ]),
    window,
  );
  expect([...shown.keys()]).toEqual(["open", "ended"]);
});

it("asks for the person when Fox gave up, until they act", () => {
  const ended = Date.parse("2026-12-30T11:00:00.000Z");
  const stopped = goal({
    status: "stopped",
    stopReason: "no-progress",
    endedAt: "2026-12-30T11:00:00.000Z",
  });
  expect(goalNeedsPerson(stopped, ended - 1)).toBe(true);
  expect(goalNeedsPerson(stopped, ended + 1)).toBe(false);
  expect(goalNeedsPerson({ ...stopped, stopReason: "person" }, ended - 1)).toBe(false);
  expect(goalNeedsPerson({ ...stopped, status: "reached", stopReason: null }, ended - 1)).toBe(
    false,
  );
});

it("takes the result of Fox's own checks for the turn they ran after", () => {
  const proof = {
    result: "incomplete" as const,
    checks: [],
    totals: { files: 1, additions: 1, deletions: 0 },
    files: [],
    visual: false,
    assistantMessageId: null,
  };
  const turn = {
    turn: 1,
    at: "2026-12-30T10:00:00.000Z",
    agent: "codex sol",
    passed: 1,
    checks: 1,
    missing: [],
    runId: RunId.make("run-1"),
    results: [{ name: "npm test", passed: true, exitCode: 0 }],
    next: "reached" as const,
  };
  expect(proofWithGoalChecks(proof, RunId.make("run-1"), [turn])).toMatchObject({
    result: "passed",
    checks: [{ command: "npm test", exitCode: 0 }],
  });
  expect(proofWithGoalChecks(proof, RunId.make("run-2"), [turn])).toBe(proof);
});
