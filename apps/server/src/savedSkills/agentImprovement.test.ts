import { expect, it } from "@effect/vitest";

import { bestRecordedAgent, chooseTestedAgent, type AgentComparison } from "./agentImprovement.ts";

const visible: AgentComparison = {
  caseId: "task-1",
  hidden: false,
  runs: [
    {
      baseline: { smoke: "passed", detail: "failed" },
      candidate: { smoke: "passed", detail: "passed" },
    },
    {
      baseline: { smoke: "passed", detail: "failed" },
      candidate: { smoke: "passed", detail: "passed" },
    },
  ],
};
const hidden: AgentComparison = { ...visible, caseId: "task-2", hidden: true };

const otherCases = Array.from({ length: 8 }, (_, index) => ({
  ...visible,
  caseId: `other-${index}`,
}));

it("chooses another agent only after repeated held-out gains on the same checks", () => {
  const compare = (cases: ReadonlyArray<AgentComparison>, available = true) =>
    chooseTestedAgent("current", { id: "candidate", available, cases: [...cases, ...otherCases] });
  expect(compare([visible, hidden])).toBe("candidate");
  expect(compare([hidden])).toBe("current");
  expect(compare([visible, hidden], false)).toBe("current");
  expect(compare([visible, { ...hidden, caseId: visible.caseId }])).toBe("current");
  expect(compare([visible, { ...hidden, runs: hidden.runs.slice(0, 1) }])).toBe("current");
  const regression: AgentComparison = {
    ...hidden,
    caseId: "later-case",
    runs: [
      ...hidden.runs,
      {
        baseline: { smoke: "passed", detail: "failed" },
        candidate: { smoke: "failed", detail: "passed" },
      },
    ],
  };
  expect(compare([visible, hidden, regression])).toBe("current");
});

it("requires the same named check to improve on both attempts", () => {
  const inconsistent: AgentComparison = {
    ...hidden,
    runs: [
      ...hidden.runs.slice(0, 1),
      {
        baseline: { smoke: "failed", detail: "passed" },
        candidate: { smoke: "passed", detail: "passed" },
      },
    ],
  };
  expect(
    chooseTestedAgent("current", {
      id: "candidate",
      available: true,
      cases: [visible, inconsistent, ...otherCases],
    }),
  ).toBe("current");
});

it("only suggests a model with ten matched tasks and no losses", () => {
  const rows = Array.from({ length: 10 }, (_, index) => ({
    task: String(index),
    outcomes: new Map([
      ["previous", { test: "failed" as const }],
      ["stronger", { test: "passed" as const }],
    ]),
  }));
  expect(bestRecordedAgent(rows.slice(1))).toBeUndefined();
  expect(bestRecordedAgent(rows)).toBe("stronger");
  rows[0]?.outcomes.set("stronger", { test: "failed" });
  rows[0]?.outcomes.set("previous", { test: "passed" });
  expect(bestRecordedAgent(rows)).toBeUndefined();
});
