import {
  ScheduledTaskWhenAsleep,
  type ScheduledTask,
  type ScheduledTaskHistoryEntry,
} from "@t3tools/contracts/scheduledTask";
import { msg, mSource, part, plural, type Msg } from "gt-i18n";

export const SCHEDULED_TASK_WHEN_ASLEEP = ScheduledTaskWhenAsleep.literals;

export const SCHEDULED_TASK_WHEN_ASLEEP_LABELS: Record<ScheduledTaskWhenAsleep, string | Msg> = {
  run_once: msg("Run once when it is back"),
  skip: msg({ context: "leave out the scheduled runs that were missed" })`Skip`,
};

type SavedChoice = Pick<ScheduledTask, "whenAsleep"> | null | undefined;

/** A new task runs late; one from before the choice existed skips. */
export const savedWhenAsleep = (task: SavedChoice): ScheduledTaskWhenAsleep =>
  task == null ? "run_once" : (task.whenAsleep ?? "skip");

/** Only a changed choice is sent, so an unrelated edit leaves an older task as it was. */
export const whenAsleepUpdate = (chosen: ScheduledTaskWhenAsleep, task: SavedChoice) =>
  task != null && chosen === savedWhenAsleep(task) ? {} : { whenAsleep: chosen };

export function scheduledTaskHistoryLabel(
  { kind, count }: Pick<ScheduledTaskHistoryEntry, "kind" | "count">,
  resolve: (message: string | Msg) => string = mSource,
): string {
  switch (kind) {
    case "started":
      return resolve(msg({ context: "scheduled task history, a run began" })`Started`);
    case "start_failed":
      return resolve(msg("Could not start"));
    case "nothing_to_do":
      return resolve(msg("Nothing to do"));
    case "check_failed":
      return resolve(msg("Check failed"));
    case "bot_paused":
      return resolve(msg("Did not start: the Bot was paused"));
    case "bot_busy":
      return resolve(msg("Did not start: the run before was not finished"));
    case "bot_limit":
      return resolve(msg("Did not start: the runs of this day are used up"));
    case "ran_late":
      return resolve(
        msg`${plural(
          { count },
          {
            one: part`Missed ${{ count }} time, ran late`,
            other: part`Missed ${{ count }} times, ran once late`,
          },
        )}`,
      );
    case "missed":
      return resolve(
        msg`${plural(
          { count },
          { one: part`Missed ${{ count }} time`, other: part`Missed ${{ count }} times` },
        )}`,
      );
    default:
      return kind.replaceAll("_", " ");
  }
}
