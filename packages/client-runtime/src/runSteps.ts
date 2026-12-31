import type { RunStep, RunStepList } from "@t3tools/contracts/runSteps";

export const PLAY_SPEEDS = [1, 4, 16] as const;
export type PlaySpeed = (typeof PLAY_SPEEDS)[number];

const LONGEST_WAIT_MS = 10_000;
const SHORTEST_WAIT_MS = 60;

/** How long a step stays while playing: as long as the run took to the next one, long waits cut. */
export function playDelay(from: RunStep | undefined, to: RunStep, speed: PlaySpeed): number {
  const took =
    from?.endedAt === undefined || to.endedAt === undefined ? 1_000 : to.endedAt - from.endedAt;
  return Math.max(SHORTEST_WAIT_MS, Math.min(LONGEST_WAIT_MS, took) / speed);
}

/** The step whose files a step shows: its own, or the nearest before it. 0 is the run's start. */
export function filesStep(list: RunStepList, step: RunStep): number | null {
  const holds = list.steps.findLast(
    (candidate) => candidate.number <= step.number && candidate.files === "saved",
  );
  return holds?.number ?? (list.startSaved ? 0 : null);
}

/** Where a mark stands on a range input whose thumb is 16 pixels wide. */
export const markPosition = (index: number, last: number) =>
  last <= 0 ? "8px" : `calc(8px + (100% - 16px) * ${index / last})`;

/** Steps after the chosen one that reached something outside this computer. */
export const permanentAfter = (list: RunStepList, step: RunStep) =>
  list.steps.filter(
    (candidate) => candidate.number > step.number && candidate.permanent !== undefined,
  );
