import { type Goal, type GoalCheck, isGoalOver } from "@t3tools/contracts/goal";

export const goalCheckName = (check: GoalCheck) =>
  check.type === "command" ? check.command : `${check.url}: ${check.text}`;

/** The message that starts a goal, so the agent knows what decides it. */
export function goalMessageText(text: string, checks: ReadonlyArray<GoalCheck>): string {
  if (checks.length === 0) return text;
  const lines = checks.map((check) =>
    check.type === "command"
      ? `- \`${check.command}\` passes`
      : `- ${check.url} shows "${check.text}"`,
  );
  // oxlint-disable-next-line t3code/no-untranslated-copy -- prompt sent to the agent
  return `${text}\n\nDone when:\n${lines.join("\n")}`;
}

export type GoalState =
  | "working"
  | "needs-you"
  | "held"
  | "checking"
  | "reviewing"
  | "paused"
  | "limited"
  | "rechecking"
  | "reached"
  | "changed-since"
  | "stopped";

/** An old result never reads as a current one. */
export function goalState(goal: Goal): GoalState {
  if (goal.rechecking === true) return "rechecking";
  if (goal.status === "reached") return goal.changedSince ? "changed-since" : "reached";
  if (goal.status === "stopped" || goal.status === "paused" || goal.status === "limited")
    return goal.status;
  if (goal.needsYou) return "needs-you";
  return goal.held ? "held" : goal.status;
}

export const goalPassed = (goal: Goal) =>
  goal.results.filter(({ status }) => status === "passed").length;

/** The start of a clock that shows the time worked so far, or null while it stands still. */
export const goalClockStart = (goal: Goal) =>
  goal.workingSince === null ? null : Date.parse(goal.workingSince) - goal.workedMs;

/** What an away person has to see: goals that ended in that time, and every open one. */
export function awayGoals<K>(
  goals: ReadonlyMap<K, Goal>,
  window: { readonly since: number; readonly until: number },
): ReadonlyMap<K, Goal> {
  return new Map(
    [...goals].filter(([, goal]) => {
      const ended = Date.parse(goal.endedAt ?? "");
      return !isGoalOver(goal.status) || (ended > window.since && ended <= window.until);
    }),
  );
}
