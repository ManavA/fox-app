import type { OrchestrationV2PlanStep } from "@t3tools/contracts/orchestrationV2";
import { CheckIcon, ChevronDownIcon, CircleDotIcon, CircleIcon } from "lucide-react";
import { msg, useGT, useMessages, type Msg } from "gt-react";
import { useId, useState } from "react";

import { textDirection } from "~/textDirection";
import { cn } from "../../lib/utils";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import type { ActiveTaskProgress, TaskListPlan } from "../../session-logic";
import { useNowSecond } from "../../hooks/useNowSecond";
import { Button } from "../ui/button";
import { ThreadDetailsSection } from "./ThreadDetailsSection";

const STATUS_LABEL = {
  pending: msg({ context: "task step that has not started" })`Pending`,
  running: msg("Running"),
  completed: msg("Completed"),
} satisfies Record<OrchestrationV2PlanStep["status"], string | Msg>;

/** The agent's latest task list; collapsed, or in a short card, it keeps only the current step. */
export function ThreadDetailsTasks({
  plan,
  compact,
}: {
  readonly plan: TaskListPlan;
  readonly compact: boolean;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const done = plan.steps.filter((step) => step.status === "completed").length;
  const current =
    plan.steps.find((step) => step.status === "running") ??
    plan.steps.find((step) => step.status === "pending");
  const count = (
    <span
      className={cn(
        "text-2xs font-medium tabular-nums",
        done === plan.steps.length ? "text-success-foreground" : "text-muted-foreground",
      )}
    >
      {done}/{plan.steps.length}
    </span>
  );

  if (compact) {
    const label = current?.text ?? gt`All done`;
    return (
      <ThreadDetailsSection
        headingId="thread-details-tasks-heading"
        title={gt`Tasks`}
        showHeading={false}
        data-thread-details-compact-rows
      >
        <div className="flex h-6 min-w-0 items-center gap-2 px-2.5 text-xs">
          <span className="shrink-0 text-muted-foreground">{gt`Tasks`}</span>
          <span
            className="min-w-0 flex-1 truncate text-left text-foreground/80"
            dir={textDirection(label)}
          >
            {label}
          </span>
          {count}
        </div>
      </ThreadDetailsSection>
    );
  }

  return (
    <ThreadDetailsSection
      headingId="thread-details-tasks-heading"
      title={gt`Tasks`}
      actions={
        <Button
          variant="ghost-muted"
          size="micro"
          aria-expanded={expanded}
          aria-label={
            expanded
              ? gt`Collapse tasks, ${{ done }} of ${{ total: plan.steps.length }} completed`
              : gt`Expand tasks, ${{ done }} of ${{ total: plan.steps.length }} completed`
          }
          onClick={() => setExpanded((value) => !value)}
        >
          {count}
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3 shrink-0 transition-transform", !expanded && "-rotate-90")}
          />
        </Button>
      }
    >
      <TaskSteps steps={expanded ? plan.steps : current ? [current] : []} />
    </ThreadDetailsSection>
  );
}

function RunningTaskDuration({ startedAt }: { readonly startedAt: string }) {
  const m = useMessages();
  const elapsed = useNowSecond() - Date.parse(startedAt);
  if (!Number.isFinite(elapsed) || elapsed < 1000) return null;
  return (
    <span className="shrink-0 text-3xs/4 text-muted-foreground tabular-nums">
      {formatDuration(elapsed, m)}
    </span>
  );
}

function TaskSteps({ steps }: { readonly steps: ReadonlyArray<OrchestrationV2PlanStep> }) {
  const gt = useGT();
  const m = useMessages();
  return (
    <ul
      data-thread-details-task-list
      className="relative flex max-h-48 flex-col overflow-y-auto text-xs"
    >
      {steps.length === 0 ? (
        <li className="px-2.5 py-1 text-muted-foreground">{gt`All done`}</li>
      ) : null}
      {steps.map((step) => (
        <li key={step.id} className="flex min-w-0 items-start gap-2 px-2.5 py-1">
          <span
            aria-hidden
            className={cn(
              "flex h-4 shrink-0 items-center [&>svg]:size-3.5",
              step.status === "completed"
                ? "text-success"
                : step.status === "running"
                  ? "text-primary"
                  : "text-muted-foreground/40",
            )}
          >
            {step.status === "completed" ? (
              <CheckIcon />
            ) : step.status === "running" ? (
              <CircleDotIcon />
            ) : (
              <CircleIcon />
            )}
          </span>
          <span
            className={cn(
              "min-w-0 flex-1 wrap-anywhere",
              step.status === "completed"
                ? "text-muted-foreground"
                : step.status === "running"
                  ? "text-foreground/90"
                  : "text-muted-foreground",
            )}
          >
            <span className="sr-only">{m(STATUS_LABEL[step.status])}: </span>
            {step.text}
          </span>
          {step.durationMs !== undefined ? (
            <span className="shrink-0 text-3xs/4 text-muted-foreground tabular-nums">
              {formatDuration(step.durationMs, m)}
            </span>
          ) : step.status === "running" && step.durationAnchorAt !== undefined ? (
            <RunningTaskDuration startedAt={step.durationAnchorAt} />
          ) : null}
        </li>
      ))}
    </ul>
  );
}

export function ThreadTaskProgress({ progress }: { readonly progress: ActiveTaskProgress }) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const { plan, current, position, total, next } = progress;

  return (
    <div className="min-w-0" data-thread-task-progress>
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={listId}
        onClick={() => setExpanded((value) => !value)}
        className="flex min-h-7 w-full min-w-0 items-center gap-2 rounded px-2 text-start text-xs text-muted-foreground hover:bg-muted/50 focus-visible:outline-ring"
      >
        <ChevronDownIcon
          aria-hidden
          className={cn("size-3 shrink-0 transition-transform", !expanded && "-rotate-90")}
        />
        <span
          className="min-w-0 max-w-[55%] shrink-0 truncate text-foreground/90"
          dir={textDirection(current.text)}
        >
          {current.text}
        </span>
        <span className="shrink-0 tabular-nums">{gt`${{ position }} of ${{ count: total }}`}</span>
        {next ? (
          <span className="flex min-w-0 shrink items-center gap-1">
            <span aria-hidden>·</span>
            <span className="shrink-0">{gt`Next`}</span>
            <span className="truncate" dir={textDirection(next.text)}>
              {next.text}
            </span>
          </span>
        ) : null}
      </button>
      <div id={listId} hidden={!expanded}>
        {expanded ? <TaskSteps steps={plan.steps} /> : null}
      </div>
    </div>
  );
}
