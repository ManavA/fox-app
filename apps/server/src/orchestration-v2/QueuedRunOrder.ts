import type {
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import { byQueuePosition, queueLane, queuePositionOf } from "@t3tools/shared/queuedRuns";

export { queuedRunsInDeliveryOrder } from "@t3tools/shared/queuedRuns";

/** A delegated completion or wake notification: delivered in request order, never moved by hand. */
export function isAutomaticCompletionRun(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "messages">,
  run: OrchestrationV2Run,
): boolean {
  return projection.messages.some(
    (message) => message.id === run.userMessageId && queueLane(message) !== "message",
  );
}

// Positions are sort keys. A promoted run keeps its own in case its steer comes back, so nothing may
// number the queue from 1 again while a steer is out. Each run ordinal has room for a million moves
// and then for every steer of a turn, whose items are numbered from `run ordinal * 1_000_000`.
const QUEUE_GAP = 2_000_000;

/** The place behind everything sent so far. */
export const lastQueuePosition = (runOrdinal: number): number => runOrdinal * QUEUE_GAP;

/** The place of a steer that was never queued: behind the runs queued before it, in send order. */
export const steerQueuePosition = (afterRunOrdinal: number, itemOrdinal: number): number =>
  (afterRunOrdinal + 0.5) * QUEUE_GAP + (itemOrdinal % 1_000_000);

/** Moves a run in front of `next` (`"first"` for the front, `undefined` for the end). Returns changed runs. */
export function moveQueuedRun(
  runs: ReadonlyArray<OrchestrationV2Run>,
  moving: OrchestrationV2Run,
  next: OrchestrationV2Run | "first" | undefined,
): ReadonlyArray<OrchestrationV2Run> {
  const others = runs
    .filter((run) => run.id !== moving.id && (run.status === "queued" || run.queuePosition != null))
    .toSorted(byQueuePosition);
  const index =
    next === "first"
      ? 0
      : next === undefined
        ? others.length
        : others.findIndex((run) => run.id === next.id);
  // Right before `next`, so a steer that is out between `next` and the run ahead of it stays ahead.
  const target = next === "first" || next === undefined ? 0 : queuePositionOf(next) - 1;
  let previous = 0;
  return others.toSpliced(index, 0, moving).flatMap((run) => {
    previous = Math.max(run === moving ? target : queuePositionOf(run), previous + 1);
    return run.queuePosition === previous ? [] : [{ ...run, queuePosition: previous }];
  });
}
