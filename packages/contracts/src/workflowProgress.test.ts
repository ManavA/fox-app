import { expect, it } from "vite-plus/test";

import { workflowStepSequence } from "./workflow.ts";

it("uses declared workflow positions only while observed steps follow that order", () => {
  const steps = [
    { name: "prepare", kind: "step", status: "completed" },
    { name: "waiting for capacity", kind: "queue", status: "completed" },
    { name: "work", kind: "agent", status: "running" },
  ] as const;
  const planned = ["prepare", "work", "check"];
  expect(workflowStepSequence(steps, planned)).toEqual({
    names: planned,
    running: ["work"],
    position: 2,
    next: "check",
  });
  expect(
    workflowStepSequence([...steps, { name: "check", kind: "step", status: "running" }], planned),
  ).toEqual({
    names: planned,
    running: ["work", "check"],
  });
  expect(workflowStepSequence(steps, ["work", "prepare", "check"])).toEqual({
    names: ["prepare", "work"],
    running: ["work"],
  });
});
