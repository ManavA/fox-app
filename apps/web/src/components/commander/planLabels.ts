import type { PlanAppStatus, PlanProblem } from "@t3tools/contracts/commander";
import type { PlanView } from "@t3tools/client-runtime/state/plans";
import { useGT } from "gt-react";

export function usePlanLabels() {
  const gt = useGT();
  const views = {
    draft: gt({ context: "state of a plan" })`Not turned on`,
    trying: gt({ context: "state of a plan" })`Trying once`,
    running: gt({ context: "state of a plan" })`Running`,
    on: gt({ context: "state of a plan" })`On`,
    blocked: gt({ context: "state of a plan" })`Waiting`,
    paused: gt({ context: "state of a plan" })`Paused`,
    off: gt({ context: "state of a plan" })`Off`,
  } satisfies Record<PlanView, string>;
  const statuses = {
    waiting: gt({ context: "state of one project in a plan" })`Waiting`,
    "checking-before": gt`Checking the present state`,
    working: gt`Agent is working`,
    checking: gt`Fox is checking`,
    passed: gt`Checks passed`,
    "passed-tests-changed": gt`Checks passed, but tests or check settings were changed`,
    failed: gt`Checks failed`,
    unchanged: gt`Nothing to change, checks passed`,
    "not-checked": gt`Not checked`,
    "not-finished": gt`Not finished`,
    unreachable: gt`Folder not reachable`,
  } satisfies Record<PlanAppStatus, string>;
  const problems = {
    "agent-failed": gt`The agent stopped early.`,
    "agent-stuck": gt`The agent needs you.`,
    "no-commit": gt`The agent said it was done, but there is no such commit.`,
    "unnamed-commit": gt`The agent made a commit but did not name it.`,
    "other-commit": gt`The agent named another commit than the one in its folder copy.`,
    uncommitted: gt`The agent left changes that are not committed.`,
    "not-based": gt`The commit does not build on the project as it was.`,
    moved: gt`The project has another folder now. Turn the plan on again to use it.`,
    git: gt`Git reported a problem.`,
    stopped: gt`The run was stopped before this project was done.`,
    dependency: gt`An earlier step did not finish.`,
  } satisfies Record<PlanProblem, string>;
  return { views, statuses, problems };
}
