export const TIME_UP = "The goal reached its time limit.";
export const TOKENS_UP = "The goal reached its token limit.";
export const GOAL_PAUSED = "The goal was paused.";
export const GOAL_STOPPED = "The goal was stopped.";

/** Only the turn was ended. The goal itself stops the workers that belong to it. */
export const isGoalStop = (reason: string) =>
  reason === TIME_UP || reason === TOKENS_UP || reason === GOAL_PAUSED || reason === GOAL_STOPPED;

export interface GoalTrouble {
  readonly lastAt: number;
  readonly lastedMs: number;
  readonly lasting: boolean;
}

/** A short trouble, such as a busy disk or a restart of a part of Fox, must not end a goal. */
const TROUBLE_ENDS_AFTER_MS = 10 * 60_000;
/** A longer gap between two troubles means that the computer slept. */
const TROUBLE_GAP_MS = 60_000;

export const troubleAfter = (previous: GoalTrouble | undefined, now: number): GoalTrouble => {
  const gap = previous === undefined ? 0 : now - previous.lastAt;
  const lastedMs = (previous?.lastedMs ?? 0) + (gap > TROUBLE_GAP_MS ? 0 : gap);
  return { lastAt: now, lastedMs, lasting: lastedMs >= TROUBLE_ENDS_AFTER_MS };
};
