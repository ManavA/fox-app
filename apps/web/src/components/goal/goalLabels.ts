import type { Goal, GoalCheckResult, GoalEasierTest, GoalTurn } from "@t3tools/contracts/goal";
import { goalPassed, type GoalState } from "@t3tools/client-runtime/state/goals";
import { useGT, useMessages } from "gt-react";
import { goalPauseReasons, goalStopReasons, type GoalStopReason } from "./goalStopReasons";

export function useGoalLabels() {
  const gt = useGT();
  const m = useMessages();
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
  const reasons = Object.fromEntries(
    Object.entries(goalStopReasons).map(([reason, text]) => [reason, m(text)]),
  ) as Record<GoalStopReason, string>;
  const pauseReason = (goal: Goal) =>
    goal.status === "paused" && goal.pauseReason ? m(goalPauseReasons[goal.pauseReason]) : null;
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
  const easier = {
    "bar-lowered": gt`Test made easier: pass mark lowered`,
    "cases-removed": gt`Test made easier: cases removed`,
    "expected-changed": gt`Test made easier: expected answer changed`,
    "grader-changed": gt`Test made easier: grader changed`,
    "judge-added": gt`Test made easier: judged by a model`,
    skipped: gt`Test made easier: some tests are skipped`,
    "checks-removed": gt`Test made easier: checks removed`,
  } satisfies Record<GoalEasierTest["kind"], string>;
  return {
    states,
    easier,
    reasons,
    pauseReason,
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
