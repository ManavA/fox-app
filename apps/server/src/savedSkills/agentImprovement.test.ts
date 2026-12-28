import { expect, it } from "@effect/vitest";

import { chooseTestedAgent, type AgentComparison } from "./agentImprovement.ts";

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

it("chooses another agent only after repeated held-out gains on the same checks", () => {
  const compare = (cases: ReadonlyArray<AgentComparison>, available = true) =>
    chooseTestedAgent("current", { id: "candidate", available, cases });
  expect(compare([visible, hidden])).toBe("candidate");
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
      cases: [visible, inconsistent],
    }),
  ).toBe("current");
});
