import type { Plan, PlanAppResult, PlanAppStatus } from "@t3tools/contracts/commander";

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
  state === "on" && look !== null && look.misses >= MISSES_TO_TELL ? look.problem : null;

const CHECKED: ReadonlySet<PlanAppStatus> = new Set(["passed", "unchanged"]);
/** How many apps need no look. A pass with changed tests is not one of them. */
export const planPassed = (apps: ReadonlyArray<PlanAppResult>) =>
  apps.filter(({ status }) => CHECKED.has(status)).length;

/**
 * The results of the newest change. A project that was away gets a later run of its own, which
 * must not hide how the others ended.
 */
export function planResults({ runs }: Plan): ReadonlyArray<PlanAppResult> {
  const newest = runs[0];
  if (newest === undefined || newest.kind === "try") return newest?.apps ?? [];
  const results = new Map<string, PlanAppResult>();
  const same = runs.filter(
    ({ kind, to, version }) => kind === "run" && to === newest.to && version === newest.version,
  );
  for (const run of same.reverse()) for (const app of run.apps) results.set(app.project, app);
  return [...results.values()];
}

/** What the newest version still waits for. */
export const planNeedsApproval = (plan: Plan) =>
  plan.state === "draft" || (plan.approved !== null && plan.approved.version !== plan.version);
