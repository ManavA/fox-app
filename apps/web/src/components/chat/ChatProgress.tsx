import { useBroadcastModeEnabled } from "../../hooks/useBroadcastMode";
import { isPlanAppOpen, isWorkflowPlan } from "@t3tools/contracts/commander";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2WorkflowOrigin } from "@t3tools/contracts/orchestrationV2";
import { workflowStepSequence } from "@t3tools/contracts/workflow";
import type { Swarm } from "@t3tools/contracts/swarm";
import { part, plural, useGT } from "gt-react";
import { ChevronUpIcon } from "lucide-react";
import { Suspense, lazy, type ReactNode } from "react";

import { serverEnvironment } from "../../state/server";
import { useEnvironmentQuery } from "../../state/query";
import type { ActiveTaskProgress } from "../../session-logic";
import { useThreadPlans } from "../commander/ThreadPlans";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { TaskSteps } from "./ThreadDetailsTasks";

const PlanCards = lazy(() =>
  import("../commander/PlanCards").then(({ PlanCards }) => ({
    default: PlanCards,
  })),
);

export function ChatProgress({
  thread,
  task,
  queued,
  queue,
  workers,
  renderWorkers,
  workflow,
  open,
  onOpenChange,
  onClose,
  fallback,
  onStop,
  onCancelQueueEdit,
}: {
  readonly thread: ScopedThreadRef;
  readonly task: ActiveTaskProgress | null;
  readonly queued: number;
  readonly queue: ReactNode;
  readonly workers: ReadonlyArray<Swarm> | undefined;
  readonly renderWorkers: (groups: ReadonlyArray<Swarm>) => ReactNode;
  readonly workflow: OrchestrationV2WorkflowOrigin | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onClose?: () => void;
  readonly fallback?: ReactNode;
  readonly onStop?: (() => void) | undefined;
  readonly onCancelQueueEdit?: (() => void) | undefined;
}) {
  const gt = useGT();
  const hidePrivate = useBroadcastModeEnabled();
  const { data: detail } = useEnvironmentQuery(
    workflow === null
      ? null
      : serverEnvironment.workflowRun({
          environmentId: workflow.environmentId,
          input: { runId: workflow.runId },
        }),
  );
  const plans = useThreadPlans(thread.environmentId, thread.threadId);
  const groups: { label: string; summary: string; rows: ReactNode; keepMounted?: boolean }[] = [];

  const ordinal =
    task === null ? null : gt`${{ position: task.position }} of ${{ count: task.total }}`;
  if (task !== null) {
    groups.push({
      label: gt`Tasks`,
      summary: `${hidePrivate ? gt`Tasks` : task.current.text}, ${ordinal}`,
      rows: <TaskSteps steps={task.plan.steps} />,
    });
  }
  if (queued > 0) {
    groups.push({
      label: gt`Queued messages`,
      summary: gt`${plural(
        { count: queued },
        {
          one: part`1 message waits`,
          other: part`${{ count: queued }} messages wait`,
        },
      )}`,
      rows: queue,
      keepMounted: true,
    });
  }

  const activeWorkers =
    workers?.filter(
      (group) =>
        group.leadThreadId === thread.threadId &&
        group.workers.some(
          ({ state }) => state === "working" || state === "blocked" || state === "queued",
        ),
    ) ?? [];
  for (const race of [false, true]) {
    const selected = activeWorkers.filter((group) => (group.race !== undefined) === race);
    if (selected.length === 0) continue;
    const agents = selected.flatMap((group) => group.workers);
    const working = agents.filter(({ state }) => state === "working").length;
    const waiting = agents.filter(({ state }) => state === "blocked" || state === "queued").length;
    const work = gt`${plural(
      { count: working },
      { one: part`1 agent works`, other: part`${{ count: working }} agents work` },
    )}`;
    const wait = gt`${plural(
      { count: waiting },
      { one: part`1 agent waits`, other: part`${{ count: waiting }} agents wait` },
    )}`;
    const shortWait = gt`${plural(
      { count: waiting },
      { one: part`1 waits`, other: part`${{ count: waiting }} wait` },
    )}`;
    const label = race ? gt`Race` : gt`Swarm`;
    const counts = working === 0 ? wait : waiting === 0 ? work : `${work}, ${shortWait}`;
    groups.push({
      label,
      summary: activeWorkers.length === selected.length ? counts : `${label}: ${counts}`,
      rows: renderWorkers(selected),
    });
  }

  if (detail !== null && detail.run.endedAt === null && !detail.run.retired) {
    const { names, running, position, next } = workflowStepSequence(
      detail.steps,
      detail.run.plannedSteps,
    );
    const ordinal =
      position === undefined ? null : gt`Step ${{ position }} of ${{ count: names.length }}`;
    groups.push({
      label: gt`Workflow`,
      summary: [
        ordinal,
        hidePrivate ? gt`Workflow` : running.length > 0 ? running.join(", ") : detail.run.title,
        hidePrivate || next === undefined ? null : gt`next: ${{ name: next }}`,
      ]
        .filter(Boolean)
        .join(", "),
      rows: (
        <ul className="space-y-1 px-2 py-1 text-xs">
          {names.map((name) => (
            <li
              key={name}
              className="wrap-anywhere"
              aria-current={running.length === 1 && running[0] === name ? "step" : undefined}
            >
              <span dir="auto">{name}</span>
            </li>
          ))}
        </ul>
      ),
    });
  }

  if (plans !== null && plans.plans.length > 0) {
    const active = plans.plans.filter((plan) => {
      const latest = plan.runs[0];
      return (
        plan.asks === true ||
        plan.state === "draft" ||
        (latest !== undefined && latest.state !== "ended")
      );
    });
    const summaries = (active.length > 0 ? active : plans.plans.slice(0, 1)).map((plan) => {
      if (plan.asks === true) return `${gt`Needs your answer`}: ${plan.body.title}`;
      const run = plan.runs[0];
      if (!plans.workflows || run === undefined || run.state === "ended") return plan.body.title;
      const working = run.apps.filter(
        ({ status }) => status !== "waiting" && isPlanAppOpen(status),
      );
      const current = working.length === 1 ? working[0] : undefined;
      if (current === undefined) return plan.body.title;
      const ordered = run.version === plan.version && plan.body.limits.atOnce === 1;
      if (!ordered) return current.name;
      const position = run.apps.indexOf(current) + 1;
      const next = run.apps.find(({ status }) => status === "waiting");
      return [
        isWorkflowPlan(plan.body)
          ? null
          : gt`Project ${{ position }} of ${{ count: run.apps.length }}`,
        current.name,
        next ? gt`next: ${{ name: next.name }}` : null,
      ]
        .filter(Boolean)
        .join(", ");
    });
    groups.push({
      label: gt`Commander`,
      summary: hidePrivate ? gt`Commander` : summaries.join(", "),
      rows: (
        <Suspense>
          <PlanCards environmentId={thread.environmentId} list={plans} embedded />
        </Suspense>
      ),
    });
  }

  const first = groups[0];
  if (first === undefined) return fallback;
  const queueSummary = groups[1]?.keepMounted ? groups[1].summary : null;
  const rest = groups
    .slice(queueSummary === null ? 1 : 2)
    .map(({ summary }) => summary.replace(/\s+/g, " ").trim())
    .join(", ");
  const next =
    hidePrivate || task?.next === undefined ? null : gt`next: ${{ name: task.next.text }}`;
  const current = first.summary.replace(/\s+/g, " ").trim();
  const label = [current, next, queueSummary, rest].filter(Boolean).join(", ");
  return (
    <div className="flex min-w-0 items-center">
      <Popover
        open={open}
        onOpenChange={onOpenChange}
        onOpenChangeComplete={(next) => {
          if (!next) onClose?.();
        }}
      >
        <PopoverTrigger
          data-chat-progress
          data-tour={plans?.plans.length ? "plan-head" : undefined}
          aria-label={label}
          render={
            <button
              type="button"
              className="flex min-h-7 min-w-0 flex-1 items-center gap-2 rounded px-2 text-start text-xs text-foreground/90 hover:bg-muted/50 focus-visible:outline-ring"
            />
          }
        >
          <ChevronUpIcon aria-hidden className="size-3 shrink-0" />
          <span
            aria-hidden="true"
            dir="auto"
            className="flex min-w-0 items-center whitespace-nowrap"
          >
            {task === null ? (
              <span className="min-w-0 shrink-[2] truncate">{current}</span>
            ) : (
              <span className="flex min-w-0 shrink-[2]">
                <span className="min-w-0 truncate">
                  {hidePrivate ? gt`Tasks` : task.current.text}
                </span>
                <span className="shrink-0 tabular-nums">, {ordinal}</span>
              </span>
            )}
            {next === null ? null : <span className="min-w-0 shrink-[5] truncate">, {next}</span>}
            {queueSummary === null ? null : (
              <span className="max-w-[40%] shrink-0 truncate">, {queueSummary}</span>
            )}
            {rest ? <span className="min-w-0 truncate">, {rest}</span> : null}
          </span>
        </PopoverTrigger>
        <PopoverPopup
          keepMounted
          initialFocus={false}
          finalFocus={onCancelQueueEdit === undefined ? undefined : false}
          side="top"
          padding="compact"
          aria-label={gt`Progress`}
          className="w-[min(var(--anchor-width),42rem)] overflow-hidden"
        >
          <div className="max-h-[min(55dvh,calc(var(--available-height)-1rem))] space-y-2 divide-y divide-border/60 overflow-y-auto">
            {groups.map(({ label, rows, keepMounted }) => (
              <section key={label} aria-label={label} className="pb-2 last:pb-0">
                <h3 className="px-2 py-1 text-xs font-medium text-muted-foreground">{label}</h3>
                {!hidePrivate && (open || keepMounted) ? rows : null}
              </section>
            ))}
          </div>
        </PopoverPopup>
      </Popover>
      {onCancelQueueEdit === undefined || open ? null : (
        <button
          type="button"
          onClick={onCancelQueueEdit}
          aria-label={gt`Cancel editing queued message`}
          className="shrink-0 px-2 text-xs text-muted-foreground hover:underline"
        >
          {gt`Cancel`}
        </button>
      )}
      {onStop === undefined ? null : (
        <button
          type="button"
          onClick={onStop}
          aria-label={gt`Stop generation`}
          className="shrink-0 px-2 text-xs text-muted-foreground hover:underline"
        >
          {gt`Stop`}
        </button>
      )}
    </div>
  );
}
