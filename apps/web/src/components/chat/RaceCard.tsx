import type { RaceAction, Swarm, SwarmWorker } from "@t3tools/contracts/swarm";
import { T, useGT } from "gt-react";
import { CheckIcon } from "lucide-react";
import { Button } from "../ui/button";

export function RaceCard({
  group,
  canKeep,
  busy,
  error,
  onAction,
  onSeeChanges,
}: {
  readonly group: Swarm;
  readonly canKeep: boolean;
  readonly busy: boolean;
  readonly error?: string | undefined;
  readonly onAction: (action: RaceAction["action"]) => void;
  readonly onSeeChanges: (worker: SwarmWorker) => void;
}) {
  const gt = useGT();
  const { race } = group;
  if (race === undefined) return null;
  const states = {
    queued: gt`Waiting`,
    working: gt`Working`,
    blocked: gt`Needs a reply`,
    done: gt`Done`,
    failed: gt`Failed`,
    stopped: gt`Stopped`,
  };
  const reasons = {
    "checks-passed": gt`Passed checks`,
    "fewer-callers": gt`Fewer callers missed`,
    "smallest-change": gt`Smallest change`,
  };
  return (
    <section
      data-race-card=""
      aria-label={gt`Race results`}
      className="overflow-hidden rounded-lg border bg-background text-sm"
    >
      <div className="border-b px-3 py-2 font-medium">
        <T>Race</T> · {group.title}
      </div>
      <ul className="divide-y">
        {group.workers.map((worker) => {
          const evidence = race.results[worker.workerId];
          const selected = !race.undone && race.kept === worker.workerId;
          const available = race.availableWorkerIds?.includes(worker.workerId) ?? !race.undone;
          const canSelect = available && (race.kept === null || race.undone);
          const seconds =
            worker.endedAt !== null && worker.startedAt !== null
              ? Math.max(
                  0,
                  Math.round((Date.parse(worker.endedAt) - Date.parse(worker.startedAt)) / 1000),
                )
              : null;
          const reason =
            race.suggestion?.workerId === worker.workerId ? race.suggestion.reason : null;
          return (
            <li key={worker.workerId} className="space-y-1.5 px-3 py-2">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <span className="font-medium">{worker.title}</span>
                <span className="text-muted-foreground">{states[worker.state]}</span>
                {seconds !== null ? (
                  <span className="text-muted-foreground">{gt`${{ seconds }} s`}</span>
                ) : null}
                {selected && !race.undone ? (
                  <span>
                    <T>Kept</T>
                  </span>
                ) : reason && race.kept === null && !race.undone ? (
                  <span data-race-recommendation="">
                    <CheckIcon
                      aria-hidden
                      className="me-1 inline-block size-3.5 align-text-bottom"
                    />
                    {reasons[reason]}
                  </span>
                ) : null}
              </div>
              {(worker.reason ?? worker.lastActivity?.text ?? worker.lastLine) ? (
                <p className="text-muted-foreground [overflow-wrap:anywhere]">
                  {worker.reason ?? worker.lastActivity?.text ?? worker.lastLine}
                </p>
              ) : null}
              {evidence ? (
                <p className="flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground">
                  <span>
                    {evidence.checks === "passed"
                      ? evidence.checkCommands?.length
                        ? gt`Checks passed: ${{ commands: evidence.checkCommands.join(", ") }}`
                        : gt`Checks passed`
                      : evidence.checks === "failed"
                        ? gt`Checks failed: ${{ names: evidence.failedChecks.join(", ") }}`
                        : evidence.checks === "none"
                          ? gt`No checks found`
                          : gt`Checks unavailable`}
                  </span>
                  <span>
                    {evidence.files === 1
                      ? gt`1 file, ${{ lines: evidence.lines }} lines changed`
                      : gt`${{ files: evidence.files }} files, ${{ lines: evidence.lines }} lines changed`}
                  </span>
                  {evidence.callers === null ? null : (
                    <span>{gt`${{ callers: evidence.callers }} callers missed`}</span>
                  )}
                </p>
              ) : worker.state === "done" ? (
                <p className="text-muted-foreground">
                  {evidence === null ? gt`Comparison unavailable` : gt`Waiting for checks`}
                </p>
              ) : null}
              <div className="flex flex-wrap gap-1">
                {worker.threadId !== null && (canSelect || selected) ? (
                  <Button size="xs" variant="outline" onClick={() => onSeeChanges(worker)}>
                    <T>See changes</T>
                  </Button>
                ) : null}
                {selected && race.cleanupPending && canKeep ? (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      onAction({ type: "keep", workerId: worker.workerId, discard: false })
                    }
                  >
                    <T>Try cleanup again</T>
                  </Button>
                ) : null}
                {canKeep && evidence && evidence.files > 0 && canSelect ? (
                  <Button
                    size="xs"
                    disabled={busy}
                    onClick={() =>
                      onAction({ type: "keep", workerId: worker.workerId, discard: false })
                    }
                  >
                    <T>Keep this one</T>
                  </Button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      {error ? (
        <p role="alert" className="border-t px-3 py-2 text-destructive">
          {error}
        </p>
      ) : null}
      {race.canUndo || race.undone ? (
        <div className="border-t px-3 py-2">
          {race.undone ? (
            <T>Undone</T>
          ) : canKeep ? (
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => onAction({ type: "undo" })}
            >
              <T>Undo</T>
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
