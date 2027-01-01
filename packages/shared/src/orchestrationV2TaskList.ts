import type { OrchestrationV2PlanStep } from "@t3tools/contracts/orchestrationV2";

export function activeTaskListStep(steps: ReadonlyArray<OrchestrationV2PlanStep>) {
  const index = steps.findIndex((step) => step.status === "running");
  const current = steps[index];
  if (current === undefined) return null;
  return {
    current,
    position: index + 1,
    total: steps.length,
    next: steps.find((step, position) => position > index && step.status === "pending"),
  };
}
