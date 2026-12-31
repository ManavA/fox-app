import type { Goal, GoalCheckResult, GoalTurn } from "@t3tools/contracts/goal";
import { goalPassed, type GoalState } from "@t3tools/client-runtime/state/goals";
import { useGT } from "gt-react";

export function useGoalLabels() {
  const gt = useGT();
  const states = {
    working: gt`Working`,
    "needs-you": gt`Needs you`,
    held: gt`Waiting for the computer`,
    checking: gt`Checking`,
    reviewing: gt`Another agent is looking`,
    paused: gt`Paused`,
    limited: gt`Waiting for usage`,
    rechecking: gt`Checking`,
    reached: gt`Reached`,
    "changed-since": gt`Changed since`,
    stopped: gt`Not reached`,
  } satisfies Record<GoalState, string>;
  const reasons = {
    time: gt`Time limit`,
    turns: gt`Turn limit`,
    tokens: gt`Token limit`,
    "no-progress": gt`No progress`,
    "agent-failed": gt`The agent failed`,
    "no-reviewer": gt`No agent could decide`,
    changed: gt`Changed since it was reached`,
    person: gt`You stopped it`,
    "chat-closed": gt`The chat was closed`,
  } satisfies Record<NonNullable<Goal["stopReason"]>, string>;
  const results = {
    passed: gt`Passed`,
    failed: gt`Failed`,
    "timed-out": gt`Took too long`,
    "cannot-run": gt`Could not run`,
  } satisfies Record<GoalCheckResult["status"], string>;
  const next = {
    continue: gt`Went on`,
    "other-approach": gt`Other approach`,
    "other-agent": gt`Other agent`,
    reached: gt`Reached`,
    stopped: gt`Stopped`,
  } satisfies Record<GoalTurn["next"], string>;
  return {
    states,
    reasons,
    results,
    next,
    proof: (goal: Goal) =>
      goal.checks.length > 0
        ? gt`${{ passed: goalPassed(goal) }} of ${{ checks: goal.checks.length }} checks`
        : goal.review?.verdict === "reached"
          ? gt`Another agent agreed`
          : gt`No checks`,
  };
}
