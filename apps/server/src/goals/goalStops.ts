export const TIME_UP = "The goal reached its time limit.";
export const GOAL_PAUSED = "The goal was paused.";
export const GOAL_STOPPED = "The goal was stopped.";

/** Only the turn was ended. The goal itself stops the workers that belong to it. */
export const isGoalStop = (reason: string) =>
  reason === TIME_UP || reason === GOAL_PAUSED || reason === GOAL_STOPPED;
