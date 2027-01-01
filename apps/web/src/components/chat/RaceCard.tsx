import { AgentInlineMarkdown } from "./AgentInlineMarkdown";
import type { RaceAction, Swarm, SwarmWorker } from "@t3tools/contracts/swarm";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { CheckIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "../ui/button";
import { formatWholeSecondsDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { useNowSecond } from "../../hooks/useNowSecond";

export function WorkingAgentTime({ startedAt }: { readonly startedAt: string }) {
  const m = useMessages();
  const elapsed = useNowSecond() - Date.parse(startedAt);
  if (!Number.isFinite(elapsed) || elapsed < 0) return null;
  return (
    <span className="shrink-0 text-muted-foreground tabular-nums">
      {formatWholeSecondsDuration(elapsed, m)}
    </span>
  );
}

export function RaceCard({
  group,
  canKeep,
  busy,
  error,
  fit,
  onStop,
  onAction,
  onSeeChanges,
  onOpen,
}: {
  readonly group: Swarm;
  readonly canKeep: boolean;
  readonly busy: boolean;
  readonly error?: string | undefined;
  readonly fit?: ReactNode;
  readonly onStop: () => void;
  readonly onAction: (action: RaceAction["action"]) => void;
  readonly onSeeChanges: (worker: SwarmWorker) => void;
  readonly onOpen: (worker: SwarmWorker) => void;
}) {
  const gt = useGT();
  const { race } = group;
  if (race === undefined) return null;
  const states = {
    queued: gt`Waiting`,
    working: gt`Working`,
    blocked: gt`Needs a reply`,
    done: gt`Finished`,
    failed: gt`Failed`,
    stopped: gt`Stopped`,
  };
  const reasons = {
    "checks-passed": gt`Passed checks`,
    "fewer-callers": gt`Fewer callers missed`,
  };
  const finished = group.counts.queued + group.counts.working + group.counts.blocked === 0;
  const completed = group.workers.filter(({ state }) => state === "done");
  const durations = completed
    .flatMap(({ workerId, startedAt, endedAt }) =>
      startedAt === null || endedAt === null
        ? []
        : [{ workerId, duration: Date.parse(endedAt) - Date.parse(startedAt) }],
    )
    .toSorted((a, b) => a.duration - b.duration);
  const [fastest, nextFastest] = durations;
  const changes = completed
    .flatMap(({ workerId }) => {
      const evidence = race.results[workerId];
      return evidence && evidence.files > 0 ? [{ workerId, ...evidence }] : [];
    })
    .toSorted((a, b) => a.lines - b.lines || a.files - b.files);
  const [smallest, nextSmallest] = changes;
  const fastestId =
    finished && fastest && nextFastest && fastest.duration < nextFastest.duration
      ? fastest.workerId
      : null;
  const smallestId =
    finished &&
    completed.every(({ workerId }) => race.results[workerId] !== undefined) &&
    smallest &&
    nextSmallest &&
    (smallest.lines !== nextSmallest.lines || smallest.files !== nextSmallest.files)
      ? smallest.workerId
      : null;
  const checkReasons = {
    "no-test-command": gt`No test command`,
    "cannot-start": gt`Could not run tests`,
    "timed-out": gt`Tests timed out`,
    "needs-permission": gt`Tests need permission`,
    "checkout-changed": gt`Tests changed the folder`,
  };
  return (
    <section
      data-race-card=""
      aria-label={gt`Race results`}
      className="mb-4 overflow-hidden rounded-lg border bg-background text-sm"
    >
      <div className="flex min-h-10 items-center gap-2 border-b px-3 py-1.5">
        <span className="min-w-0 flex-1 truncate font-medium">
          <T>Race</T> · <AgentInlineMarkdown text={group.title} />
        </span>
        {!finished && canKeep ? (
          <Button size="xs" variant="secondary" disabled={busy} onClick={onStop}>
            <T>Stop</T>
          </Button>
        ) : null}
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
          const detail = (
            worker.reason ??
            worker.lastActivity?.text ??
            worker.lastLine
          )?.replaceAll(/\s+/g, " ");
          const working = worker.state === "working" || worker.state === "blocked";
          const active = working || worker.state === "queued";
          const showChanges =
            worker.threadId !== null &&
            (canSelect || selected) &&
            (evidence?.files ?? worker.changedFiles?.count ?? 0) > 0;
          const keptFiles = race.keptFolders?.find(
            ({ workerId }) => workerId === worker.workerId,
          )?.files;
          const showCleanup = selected && race.cleanupPending && canKeep;
          const showKeep =
            canKeep &&
            evidence &&
            evidence.files > 0 &&
            evidence.checkReason !== "checkout-changed" &&
            canSelect;
          return (
            <li key={worker.workerId} className="space-y-1.5 px-3 py-2">
              <div
                className={
                  active
                    ? "flex items-baseline gap-x-2"
                    : "flex flex-wrap items-baseline gap-x-2 gap-y-1"
                }
              >
                <span className={active ? "max-w-[50%] truncate font-medium" : "font-medium"}>
                  {worker.threadId === null ? (
                    <AgentInlineMarkdown text={worker.title} />
                  ) : (
                    <button
                      type="button"
                      className="cursor-pointer hover:underline"
                      onClick={() => onOpen(worker)}
                    >
                      <AgentInlineMarkdown text={worker.title} />
                    </button>
                  )}
                  {worker.effort ? ` · ${worker.effort.label}` : null}
                </span>
                <span className="shrink-0 text-muted-foreground">{states[worker.state]}</span>
                {active && detail ? (
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">{detail}</span>
                ) : null}
                {seconds !== null ? (
                  <span className="text-muted-foreground">{gt`${{ seconds }} s`}</span>
                ) : working && worker.startedAt !== null ? (
                  <WorkingAgentTime startedAt={worker.startedAt} />
                ) : null}
                {fastestId === worker.workerId ? (
                  <span>
                    <T>Fastest</T>
                  </span>
                ) : null}
                {smallestId === worker.workerId ? (
                  <span>
                    <T>Smallest change</T>
                  </span>
                ) : null}
                {selected && !race.undone ? (
                  <span>
                    <T>Kept</T>
                  </span>
                ) : reason && race.kept === null && !race.undone && reason !== "smallest-change" ? (
                  <span data-race-recommendation="">
                    <CheckIcon
                      aria-hidden
                      className="me-1 inline-block size-3.5 align-text-bottom"
                    />
                    {reasons[reason]}
                  </span>
                ) : null}
              </div>
              {!active && detail ? (
                <p className="truncate text-muted-foreground">
                  <AgentInlineMarkdown text={detail} />
                </p>
              ) : null}
              {evidence ? (
                <p className="flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground">
                  <span>
                    {evidence.checkReason
                      ? evidence.checkCommands?.length
                        ? gt`${{ reason: checkReasons[evidence.checkReason] }}: ${{ commands: evidence.checkCommands.join(", ") }}`
                        : checkReasons[evidence.checkReason]
                      : evidence.checks === "passed"
                        ? evidence.checkCommands?.length
                          ? gt`Checks passed: ${{ commands: evidence.checkCommands.join(", ") }}`
                          : gt`Checks passed`
                        : evidence.checks === "failed"
                          ? gt`Checks failed: ${{ names: evidence.failedChecks.join(", ") }}`
                          : evidence.checks === "none"
                            ? gt`No checks found`
                            : gt`Could not run tests`}
                  </span>
                  <span>
                    {gt`${plural(
                      { count: evidence.files },
                      {
                        one: part`${{ count: evidence.files }} file`,
                        other: part`${{ count: evidence.files }} files`,
                      },
                    )}, ${plural(
                      { lines: evidence.lines },
                      {
                        one: part`${{ lines: evidence.lines }} line changed`,
                        other: part`${{ lines: evidence.lines }} lines changed`,
                      },
                    )}`}
                  </span>
                  {!evidence.callers ? null : (
                    <span>{gt`${{ callers: evidence.callers }} callers missed`}</span>
                  )}
                </p>
              ) : worker.state === "done" ? (
                <p className="text-muted-foreground">
                  {evidence === null ? gt`Comparison unavailable` : gt`Waiting for checks`}
                </p>
              ) : null}
              {keptFiles ? (
                <p className="text-muted-foreground">
                  {gt`Folder kept. Only it has: ${{ files: keptFiles.join(", ") }}`}
                </p>
              ) : null}
              {showChanges || showCleanup || showKeep ? (
                <div className="flex flex-wrap gap-1">
                  {showChanges ? (
                    <Button size="xs" variant="outline" onClick={() => onSeeChanges(worker)}>
                      <T>See changes</T>
                    </Button>
                  ) : null}
                  {showCleanup ? (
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
                  {showKeep ? (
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
              ) : null}
            </li>
          );
        })}
      </ul>
      {error ? (
        <p role="alert" className="border-t px-3 py-2 text-destructive">
          <AgentInlineMarkdown text={error} />
        </p>
      ) : null}
      {fit}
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
