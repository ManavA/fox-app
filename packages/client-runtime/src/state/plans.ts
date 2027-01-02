import {
  isWorkflowPlan,
  type Plan,
  type PlanAppResult,
  type PlanAppStatus,
} from "@t3tools/contracts/commander";

export type PlanView =
  | "draft"
  | "trying"
  | "running"
  | "on"
  /** On or started, but workflows are off, its branch cannot be read or its runs are used up. */
  | "blocked"
  | "paused"
  | "off";

/** One missed look is no news: the network comes and goes. */
const MISSES_TO_TELL = 2;

export function planView(plan: Plan, workflows = true): PlanView {
  const run = plan.runs[0];
  if (run !== undefined && run.state !== "ended") {
    return !workflows ? "blocked" : run.kind === "try" ? "trying" : "running";
  }
  if (plan.state !== "on") return plan.state;
  return !workflows || planProblem(plan) !== null || plan.look?.held === true ? "blocked" : "on";
}

export const planProblem = ({ state, look }: Plan) =>
  state === "on" &&
  look !== null &&
  // A folder that moved does not come back by itself.
  (look.misses >= MISSES_TO_TELL || look.problem === "moved")
    ? look.problem
    : null;

const CHECKED: ReadonlySet<PlanAppStatus> = new Set(["passed", "unchanged"]);
/** How many apps need no look. A pass with changed tests is not one of them. */
export const planPassed = (apps: ReadonlyArray<PlanAppResult>) =>
  apps.filter(({ status }) => CHECKED.has(status)).length;

/**
 * The newest result of each project. A later run of a part of them must not hide how the others
 * ended.
 */
export function planResults({ runs, body, version }: Plan): ReadonlyArray<PlanAppResult> {
  const newest = runs[0];
  if (newest === undefined) return [];
  if (isWorkflowPlan(body)) {
    if (newest.version !== version) return newest.apps;
    const order = new Map(body.steps.map((step, index) => [step.id, index]));
    return [...newest.apps].sort(
      (one, other) =>
        (order.get(one.stepId ?? "") ?? Number.MAX_SAFE_INTEGER) -
        (order.get(other.stepId ?? "") ?? Number.MAX_SAFE_INTEGER),
    );
  }
  if (newest.kind === "try") return newest.apps;
  const results = new Map(newest.apps.map((app) => [app.project, app]));
  const wanted = body.apps.map(({ project }) => project);
  for (const run of runs) {
    if (run.kind === "try") continue;
    for (const app of run.apps) {
      if (wanted.includes(app.project) && !results.has(app.project)) results.set(app.project, app);
    }
  }
  return [...results.values()].sort(
    (one, other) => wanted.indexOf(one.project) - wanted.indexOf(other.project),
  );
}

/** What the newest version still waits for. */
export const planNeedsApproval = (plan: Plan) =>
  plan.state === "draft" || (plan.approved !== null && plan.approved.version !== plan.version);
