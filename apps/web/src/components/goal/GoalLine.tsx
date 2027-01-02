import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { Goal, GoalAction, GoalCheckResult, GoalTurn } from "@t3tools/contracts/goal";
import {
  goalCheckName,
  goalClockStart,
  goalState,
  type GoalState,
} from "@t3tools/client-runtime/state/goals";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { formatTokens } from "@t3tools/shared/usageFormat";
import { plural, part, T, useGT, useLocale, useMessages } from "gt-react";
import {
  ChevronRightIcon,
  PauseIcon,
  PlayIcon,
  RotateCwIcon,
  TargetIcon,
  XIcon,
} from "lucide-react";
import { useId, useState } from "react";
import { tickLiveDuration } from "~/lib/tickTextContent";
import { cn } from "~/lib/utils";
import { Button, InlineButton } from "../ui/button";
import { GoalAgent } from "./GoalAgent";
import { useGoalLabels } from "./goalLabels";

type Action = Exclude<GoalAction["action"]["type"], "edit">;

const TONES: Partial<Record<GoalState, string>> = {
  "needs-you": "text-info-foreground",
  reached: "text-success-foreground",
  "changed-since": "text-warning-foreground",
  stopped: "text-warning-foreground",
};

export function GoalLine({
  environmentId,
  goal,
  turns,
  canAct,
  busy = false,
  error = null,
  racer = null,
  onAction,
  onEdit,
  onOpenThread,
}: {
  readonly environmentId: EnvironmentId;
  readonly goal: Goal;
  readonly turns: ReadonlyArray<GoalTurn>;
  readonly canAct: boolean;
  readonly busy?: boolean;
  readonly error?: string | null;
  /** The chat of an agent in a race that goes on in this chat. */
  readonly racer?: ThreadId | null;
  readonly onAction: (action: Action) => void;
  readonly onEdit: () => void;
  readonly onOpenThread: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const labels = useGoalLabels();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const state = goalState(goal);
  const pauseReason = labels.pauseReason(goal);
  const over = goal.status === "reached" || goal.status === "stopped";
  const clock = goalClockStart(goal);
  const time = (
    <span
      key={clock}
      className="tabular-nums"
      {...(clock === null
        ? { children: formatDuration(goal.workedMs, m) }
        : { ref: tickLiveDuration(environmentId, clock, m, locale) })}
    />
  );
  const easier = goal.easierTests ?? [];
  const unread = goal.editedTests.filter((file) => easier.every((test) => test.file !== file));
  const recheck =
    over && goal.checks.length > 0 && (goal.changedSince || goal.status === "stopped");
  return (
    <section
      aria-label={gt`Goal`}
      data-goal-state={state}
      className="mx-auto w-full max-w-(--chat-content-max-width) px-1 pb-2 text-xs text-muted-foreground"
    >
      <div className="flex min-w-0 items-center gap-2">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen(!open)}
          className="flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-1 text-start hover:bg-muted pointer-coarse:min-h-11"
        >
          <TargetIcon aria-hidden className="size-3.5 shrink-0" />
          <span dir="auto" className="min-w-0 flex-1 truncate text-foreground">
            {goal.text}
          </span>
          <span role="status" className={cn("shrink-0", TONES[state])}>
            {pauseReason !== null ? (
              <>
                {labels.states[state]}
                <span className="max-sm:sr-only"> · {pauseReason}</span>
              </>
            ) : state !== "stopped" || !goal.stopReason ? (
              labels.states[state]
            ) : goal.stopReason === "changed" ? (
              labels.reasons.changed
            ) : (
              <>
                {labels.states[state]}
                <span className="max-sm:sr-only"> · {labels.reasons[goal.stopReason]}</span>
              </>
            )}
          </span>
          <span className="shrink-0 tabular-nums max-sm:sr-only">{labels.proof(goal)}</span>
          {time}
          <ChevronRightIcon
            aria-hidden
            className={cn("size-3 shrink-0 rtl:rotate-180", open && "rotate-90 rtl:rotate-90")}
          />
        </button>
        {!canAct ? null : over ? (
          <>
            {recheck ? (
              <Button
                size="xs"
                variant="ghost"
                disabled={busy || goal.rechecking === true}
                onClick={() => onAction("recheck")}
              >
                <RotateCwIcon className="sm:hidden" />
                <span className="max-sm:sr-only">
                  <T>Check again</T>
                </span>
              </Button>
            ) : null}
            <Button
              size="icon-sm"
              variant="ghost-muted"
              aria-label={gt`Close goal`}
              disabled={busy}
              onClick={() => onAction("dismiss")}
            >
              <XIcon />
            </Button>
          </>
        ) : (
          <Button
            size="icon-sm"
            variant="ghost-muted"
            aria-label={goal.status === "paused" ? gt`Resume goal` : gt`Pause goal`}
            disabled={busy}
            onClick={() => onAction(goal.status === "paused" ? "resume" : "pause")}
          >
            {goal.status === "paused" ? <PlayIcon /> : <PauseIcon />}
          </Button>
        )}
      </div>
      {!over && goal.missing.length > 0 ? (
        <p dir="auto" className="truncate px-1 ps-6.5">
          {gt`Still missing: ${{ missing: goal.missing.join(", ") }}`}
        </p>
      ) : null}
      {easier[0] === undefined ? null : (
        <p className="flex min-w-0 gap-2 px-1 ps-6.5 text-warning-foreground">
          <span className="shrink-0">{labels.easier[easier[0].kind]}</span>
          <code dir="ltr" className="min-w-0 truncate max-sm:hidden">
            {easier[0].line}
          </code>
        </p>
      )}
      {error === null ? null : (
        <p role="alert" className="px-1 pt-1 wrap-anywhere text-destructive-foreground">
          {error}
        </p>
      )}
      {racer !== null && (goal.status === "paused" || goal.status === "stopped") ? (
        <p className="flex flex-wrap items-center gap-2 px-1 pt-1">
          <span>
            <T>A race is still running</T>
          </span>
          <InlineButton onClick={() => onOpenThread(racer)}>
            <T context="verb, opens the chat">Open chat</T>
          </InlineButton>
        </p>
      ) : null}
      <div
        id={panelId}
        hidden={!open}
        className="mt-1 max-h-[min(40dvh,24rem)] space-y-4 overflow-y-auto rounded-md bg-card p-3"
      >
        {open ? (
          <>
            <p dir="auto" className="whitespace-pre-wrap wrap-anywhere text-sm text-foreground">
              {goal.text}
            </p>
            {goal.stopReason === null ? null : (
              <p className="text-warning-foreground">{labels.reasons[goal.stopReason]}</p>
            )}
            {pauseReason === null ? null : <p className="text-warning-foreground">{pauseReason}</p>}
            {goal.missing.length === 0 ? null : (
              <div>
                <h3 className="font-medium text-foreground">
                  <T context="what the goal still lacks">Missing</T>
                </h3>
                <ul>
                  {goal.missing.map((entry) => (
                    <li key={entry} dir="auto" className="wrap-anywhere">
                      {entry}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {goal.checks.length === 0 ? null : (
              <ul className="space-y-1">
                {goal.checks.map((check) => {
                  const name = goalCheckName(check);
                  const result = goal.results.find((entry) => goalCheckName(entry.check) === name);
                  return (
                    <li key={name}>
                      <CheckResult
                        name={name}
                        result={result}
                        label={
                          result === undefined
                            ? gt`Not run yet`
                            : goal.changedSince
                              ? gt`${{ result: labels.results[result.status] }}, changed since`
                              : labels.results[result.status]
                        }
                        old={goal.changedSince}
                      />
                    </li>
                  );
                })}
              </ul>
            )}
            {easier.length === 0 ? null : (
              <ul className="space-y-1 text-warning-foreground">
                {easier.map(({ file, kind, line }) => (
                  <li key={`${file} ${kind} ${line}`}>
                    <p className="font-medium">{labels.easier[kind]}</p>
                    <p dir="ltr" className="font-mono wrap-anywhere">
                      {file}
                    </p>
                    <p dir="ltr" className="font-mono wrap-anywhere">
                      {line}
                    </p>
                  </li>
                ))}
              </ul>
            )}
            {unread.length === 0 ? null : (
              <div className="text-warning-foreground">
                <h3 className="font-medium">
                  <T>Tests were changed</T>
                </h3>
                <ul>
                  {unread.map((file) => (
                    <li key={file} dir="ltr" className="font-mono wrap-anywhere">
                      {file}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {goal.review === null ? null : (
              <div>
                <h3 className="font-medium text-foreground">
                  {goal.review.verdict === "reached"
                    ? gt`Another agent agreed`
                    : goal.review.verdict === "not-reached"
                      ? gt`Another agent disagreed`
                      : gt`Another agent could not decide`}
                  {goal.review.outdated === true ? gt`, changed since` : null}
                </h3>
                <p dir="auto" className="whitespace-pre-wrap wrap-anywhere">
                  {goal.review.text}
                </p>
                <p className="flex flex-wrap items-center gap-2">
                  <GoalAgent environmentId={environmentId} name={goal.review.agent ?? ""} />
                  {goal.review.sameModel === true ? (
                    <>
                      <span aria-hidden>·</span>
                      <span>
                        <T>same model</T>
                      </span>
                    </>
                  ) : null}
                  {goal.review.threadId === null ? null : (
                    <InlineButton onClick={() => onOpenThread(goal.review!.threadId!)}>
                      <T context="verb, opens the chat">Open chat</T>
                    </InlineButton>
                  )}
                </p>
              </div>
            )}
            <p className="flex flex-wrap gap-x-4 gap-y-1 tabular-nums">
              <span>
                {goal.limits.turns === undefined
                  ? gt`${plural({ count: goal.turns }, { one: part`${{ count: goal.turns }} turn`, other: part`${{ count: goal.turns }} turns` })}`
                  : gt`${{ turns: goal.turns }} of ${{ limit: goal.limits.turns }} turns`}
              </span>
              {goal.limits.minutes === undefined ? null : (
                <span>{gt`Up to ${{ time: formatDuration(goal.limits.minutes * 60_000, m) }}`}</span>
              )}
              <span>
                {goal.tokens === null
                  ? gt`Tokens not reported`
                  : goal.limits.tokens === undefined
                    ? gt`${{ tokens: formatTokens(goal.tokens, locale) }} tokens`
                    : gt`${{ tokens: formatTokens(goal.tokens, locale) }} of ${{ limit: formatTokens(goal.limits.tokens, locale) }} tokens`}
              </span>
            </p>
            {turns.length === 0 ? null : (
              <ol className="space-y-1 tabular-nums">
                {turns.map((turn) => (
                  <li key={turn.turn} className="flex flex-wrap gap-x-2">
                    <span>{gt`Turn ${{ turn: turn.turn }}`}</span>
                    {turn.checks === 0 ? null : (
                      <span>{gt`${{ passed: turn.passed }} of ${{ checks: turn.checks }} checks`}</span>
                    )}
                    <span>{labels.next[turn.next]}</span>
                    <GoalAgent environmentId={environmentId} name={turn.agent} />
                  </li>
                ))}
              </ol>
            )}
            {canAct ? (
              <div className="flex flex-wrap gap-2">
                {goal.status === "reached" ? null : (
                  <Button size="xs" variant="outline" disabled={busy} onClick={onEdit}>
                    <T context="verb, edits the goal">Edit</T>
                  </Button>
                )}
                {goal.status === "stopped" ? (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() => onAction("resume")}
                  >
                    <T context="verb, resumes the goal">Resume</T>
                  </Button>
                ) : null}
                {over ? null : (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() => onAction("stop")}
                  >
                    <T context="verb, stops the goal">Stop</T>
                  </Button>
                )}
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    </section>
  );
}

export function CheckResult({
  name,
  result,
  label,
  old,
}: {
  readonly name: string;
  readonly result: GoalCheckResult | undefined;
  readonly label: string;
  readonly old: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const [open, setOpen] = useState(false);
  const line = (
    <>
      <code dir="ltr" className="min-w-0 flex-1 wrap-anywhere text-foreground">
        {name}
      </code>
      <span
        className={cn(
          "shrink-0",
          result !== undefined && (result.status !== "passed" || old) && "text-warning-foreground",
        )}
      >
        {label}
      </span>
    </>
  );
  return result === undefined ? (
    <div className="flex gap-2">{line}</div>
  ) : (
    <details
      className="group/check"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="flex cursor-pointer list-none gap-2 [&::-webkit-details-marker]:hidden">
        <ChevronRightIcon
          aria-hidden
          className="mt-0.5 size-3 shrink-0 group-open/check:rotate-90"
        />
        {line}
      </summary>
      {open ? (
        <div className="space-y-1 ps-5 pt-1">
          <p className="tabular-nums">
            {result.exitCode === null ? null : gt`Exit code ${{ code: result.exitCode }} · `}
            {formatDuration(result.durationMs, m)}
          </p>
          {result.output === "" ? (
            <p>
              <T>No output</T>
            </p>
          ) : (
            <pre
              dir="ltr"
              className="max-h-48 overflow-auto font-mono whitespace-pre-wrap wrap-anywhere"
            >
              {result.output}
            </pre>
          )}
        </div>
      ) : null}
    </details>
  );
}
