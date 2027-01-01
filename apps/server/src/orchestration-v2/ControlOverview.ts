// oxlint-disable-next-line effecttsgo/node-builtin-import -- The server fingerprints overview rows synchronously.
import * as NodeCrypto from "node:crypto";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ControlOverviewSections,
  type ControlOverviewInput,
  type ControlOverviewItem,
  type ControlOverviewResult,
  type ControlOverviewSection,
} from "@t3tools/contracts/controlOverview";
import {
  linkOriginIsFenced,
  type OrchestrationV2LinkOrigin,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { activeTaskListStep } from "@t3tools/shared/orchestrationV2TaskList";
import { redactSecrets } from "@t3tools/shared/redactSecrets";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import { Commander } from "../commander/Commander.ts";
import { ScheduledTaskService } from "../scheduledTasks/ScheduledTaskService.ts";
import { Workflows } from "../workflows/Workflows.ts";
import type { ProjectedThreadShell } from "./ProjectionStore.ts";
import { ThreadManagementService } from "./ThreadManagementService.ts";

type Rows = Partial<Record<ControlOverviewSection, ReadonlyArray<ControlOverviewItem>>>;
type MutableRows = Record<ControlOverviewSection, ControlOverviewItem[]>;

const keys = Object.keys(ControlOverviewSections.fields) as ControlOverviewSection[];
const upcomingTime = (item: ControlOverviewItem) =>
  item.kind === "queue" ? "" : (item.nextAt ?? "\uffff");

export function projectControlOverview(
  rows: Rows,
  input: ControlOverviewInput,
): ControlOverviewResult {
  const previous = input.cursor?.split(".");
  const canCompare =
    previous?.[0] === "1" &&
    previous.length === keys.length + 1 &&
    previous.slice(1).every((part) => /^[a-f0-9]{20}$/.test(part));
  const fingerprints = ["1"];
  const limit = input.limit ?? 5;
  const changedSections: ControlOverviewSection[] = [];
  const sections = {} as Record<
    ControlOverviewSection,
    ControlOverviewResult["sections"][ControlOverviewSection]
  >;
  for (const [index, key] of keys.entries()) {
    const items = (rows[key] ?? [])
      .map((item) => ({
        ...item,
        title: short(item.title),
        ...(item.progress === undefined
          ? {}
          : {
              progress: {
                ...item.progress,
                step:
                  item.progress.step === null
                    ? null
                    : { ...item.progress.step, name: short(item.progress.step.name) },
                ...(item.progress.sequence === undefined
                  ? {}
                  : {
                      sequence: {
                        ...item.progress.sequence,
                        names: item.progress.sequence.names.map(short),
                        running: item.progress.sequence.running.map(short),
                        ...(item.progress.sequence.next === undefined
                          ? {}
                          : { next: short(item.progress.sequence.next) }),
                      },
                    }),
              },
            }),
      }))
      .sort(
        (a, b) =>
          (key === "upcoming" ? upcomingTime(a).localeCompare(upcomingTime(b)) : 0) ||
          b.updatedAt.localeCompare(a.updatedAt) ||
          a.id.localeCompare(b.id),
      );
    const fingerprint = NodeCrypto.createHash("sha256")
      .update(JSON.stringify([limit, items]))
      .digest("hex")
      .slice(0, 20);
    fingerprints.push(fingerprint);
    const changed = !canCompare || previous[index + 1] !== fingerprint;
    if (changed) changedSections.push(key);
    sections[key] = { total: items.length, items: changed ? items.slice(0, limit) : [] };
  }
  return {
    cursor: fingerprints.join("."),
    changed: changedSections.length > 0,
    changedSections,
    sections,
  };
}

interface OverviewOptions {
  readonly threadLink?: (id: ThreadId) => string;
  readonly includeWorkflows?: boolean;
  readonly threadVisible?: (thread: OrchestrationV2ThreadShell) => boolean;
  readonly taskVisible?: (task: ScheduledTask) => boolean;
}

const short = (text: string) =>
  Array.from(
    redactSecrets(text)
      .replace(/[\p{Cc}\p{Cf}]/gu, " ")
      .replace(/\s+/g, " ")
      .trim(),
  )
    .slice(0, 160)
    .join("");

export function overviewLinkScope(origin: OrchestrationV2LinkOrigin | undefined): OverviewOptions {
  if (origin === undefined || !linkOriginIsFenced(origin)) return {};
  const visible = (record: { readonly linkOrigin?: OrchestrationV2LinkOrigin | undefined }) =>
    record.linkOrigin?.sessionId === origin.sessionId && record.linkOrigin.access !== "full-access";
  return { threadVisible: visible, taskVisible: visible };
}
const overviewReads = Semaphore.makeUnsafe(2);
const unavailable = () =>
  new OrchestratorMcpFailure({
    code: "orchestration_error",
    message: "Could not read the Control Fox overview.",
  });

const running = new Set(["preparing", "starting", "running", "waiting"]);
const ended = new Set(["completed", "failed", "interrupted", "cancelled", "rolled_back"]);

function addThread(
  rows: MutableRows,
  shell: ProjectedThreadShell,
  threadLink: OverviewOptions["threadLink"],
) {
  const thread: ControlOverviewItem = {
    id: shell.id,
    kind: "thread",
    threadId: shell.id,
    projectId: shell.projectId,
    title: short(shell.title),
    status: shell.activityRunStatus ?? shell.status,
    updatedAt: DateTime.formatIso(shell.updatedAt),
    ...(threadLink ? { link: threadLink(shell.id) } : {}),
  };
  const steps = shell.activeTodoSteps;
  const active = steps === undefined ? null : activeTaskListStep(steps);
  const progress =
    active === null || steps === undefined
      ? {}
      : {
          progress: {
            done: steps.filter((step) => step.status === "completed").length,
            failed: 0,
            step:
              active.current.durationAnchorAt === undefined
                ? null
                : {
                    name: active.current.text,
                    kind: "todo",
                    status: active.current.status,
                    startedAt: active.current.durationAnchorAt,
                  },
            sequence: {
              names: steps.map((step) => step.text),
              running: [active.current.text],
              position: active.position,
              ...(active.next === undefined ? {} : { next: active.next.text }),
            },
          },
        };
  if (shell.pendingRuntimeRequest !== null) {
    rows.needsPerson.push({ ...thread, ...progress, status: shell.pendingRuntimeRequest.kind });
  } else if ((shell.pendingGuestMessageCount ?? 0) > 0) {
    rows.needsPerson.push({ ...thread, ...progress, status: "guest_message" });
  } else if (shell.hasActionableProposedPlan) {
    rows.needsPerson.push({ ...thread, ...progress, status: "proposed_plan" });
  } else if (
    running.has(thread.status) ||
    backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks ?? [])
  ) {
    rows.running.push({
      ...thread,
      ...progress,
      status: running.has(thread.status) ? thread.status : "waiting",
    });
  } else if (ended.has(thread.status)) {
    rows.finished.push(thread);
  }
  if (shell.hasActionableProposedPlan) {
    rows.upcoming.push({ ...thread, id: `plan:${shell.id}`, kind: "plan", status: "proposed" });
  }
  for (const pr of shell.pullRequests ?? []) {
    if (pr.snapshot?.state !== "open") continue;
    rows.pullRequests.push({
      ...thread,
      id: `${pr.host}/${pr.repository}#${pr.number}`,
      kind: "pullRequest",
      title: short(pr.snapshot.title),
      link: redactSecrets(pr.url),
      status: pr.snapshot.isDraft ? "draft" : "open",
      updatedAt: pr.snapshot.updatedAt ?? pr.linkedAt,
    });
  }
}

const readOverview = Effect.fn("readControlOverview")(function* (
  input: ControlOverviewInput,
  options: OverviewOptions,
) {
  const threads = yield* ThreadManagementService;
  const scheduled = yield* ScheduledTaskService;
  const workflows = yield* Effect.serviceOption(Workflows);
  const commander = yield* Effect.serviceOption(Commander);
  const projectId = input.projectId;
  const workflowService =
    options.includeWorkflows === false ? undefined : Option.getOrUndefined(workflows);
  const rows: MutableRows = {
    running: [],
    needsPerson: [],
    finished: [],
    upcoming: [],
    pullRequests: [],
    pausedWorkflows: [],
  };
  const summary = yield* Effect.all(
    {
      snapshot: threads.getShellSnapshot({
        includeActiveTodoSteps: true,
        ...(workflowService !== undefined ? {} : { location: "active" }),
        ...(projectId ? { projectId } : {}),
      }),
      scheduled: scheduled.list(),
      workflowSnapshot: workflowService?.overview ?? Effect.undefined,
      plans: Option.getOrUndefined(commander)?.overview(projectId) ?? Effect.succeed([]),
    },
    { concurrency: 2 },
  ).pipe(
    Effect.tapError((cause) => Effect.logDebug("Could not read the Control Fox overview.", cause)),
    Effect.mapError(unavailable),
  );
  const visibleShells = [...summary.snapshot.threads, ...summary.snapshot.archivedThreads].filter(
    (shell) => shell.deletedAt === null && (options.threadVisible?.(shell) ?? true),
  );
  const shells = visibleShells.filter((shell) => shell.archivedAt === null);
  for (const shell of shells) addThread(rows, shell, options.threadLink);
  const byThread = new Map(shells.map((shell) => [shell.id, shell]));
  const queue = yield* threads
    .listQueuedRuns([...byThread.keys()])
    .pipe(Effect.mapError(unavailable));
  for (const { runId, threadId } of queue) {
    const shell = byThread.get(threadId);
    if (shell === undefined) continue;
    rows.upcoming.push({
      id: runId,
      kind: "queue",
      threadId,
      projectId: shell.projectId,
      title: shell.title,
      status: "queued",
      updatedAt: DateTime.formatIso(shell.updatedAt),
      ...(options.threadLink ? { link: options.threadLink(threadId) } : {}),
    });
  }
  for (const task of summary.scheduled.tasks) {
    if (
      !task.enabled ||
      (projectId !== undefined && task.projectId !== projectId) ||
      options.taskVisible?.(task) === false
    )
      continue;
    rows.upcoming.push({
      id: task.id,
      kind: "scheduledTask",
      title: short(task.title),
      status: "scheduled",
      projectId: task.projectId,
      updatedAt: task.updatedAt,
      ...(task.threadId === null
        ? {}
        : {
            threadId: task.threadId,
            ...(options.threadLink ? { link: options.threadLink(task.threadId) } : {}),
          }),
      ...(task.nextRunAt === null ? {} : { nextAt: task.nextRunAt }),
    });
  }

  const visibleThreadIds = new Set(shells.map(({ id }) => id));
  for (const plan of summary.plans) {
    if (
      options.threadVisible !== undefined &&
      (plan.threadId === null || !visibleThreadIds.has(plan.threadId))
    )
      continue;
    const item: ControlOverviewItem = {
      id: plan.planId,
      kind: "plan",
      title: plan.title,
      status: plan.state,
      projectId: plan.projectId,
      updatedAt: plan.updatedAt,
      ...(plan.threadId === null
        ? {}
        : {
            threadId: plan.threadId,
            ...(options.threadLink ? { link: options.threadLink(plan.threadId) } : {}),
          }),
    };
    if (plan.state === "draft" || plan.state === "paused") rows.needsPerson.push(item);
    if (plan.state === "paused") continue;
    if (plan.runState === "running") {
      rows.running.push({ ...item, status: "running" });
    } else {
      rows.upcoming.push(plan.runState === "queued" ? { ...item, status: "queued" } : item);
    }
  }

  const workflowThreads = new Map<string, OrchestrationV2ThreadShell>();
  for (const shell of visibleShells) {
    if (shell.workflowRun !== undefined && !workflowThreads.has(shell.workflowRun.runId)) {
      workflowThreads.set(shell.workflowRun.runId, shell);
    }
  }
  const questions = summary.workflowSnapshot?.waitingOn;
  for (const run of summary.workflowSnapshot?.runs ?? []) {
    const stepThread = workflowThreads.get(run.runId);
    const workflowProject = stepThread?.projectId ?? run.projectId;
    if (projectId !== undefined && workflowProject !== projectId) continue;
    if (options.threadVisible !== undefined && stepThread === undefined) continue;
    const item: ControlOverviewItem = {
      id: run.runId,
      kind: "workflow",
      title: short(run.title || run.workflow),
      status: run.status,
      updatedAt: run.updatedAt,
      ...(run.progress === undefined ? {} : { progress: run.progress }),
      ...(workflowProject === undefined ? {} : { projectId: workflowProject }),
      ...(stepThread === undefined
        ? {}
        : {
            threadId: stepThread.id,
            ...(options.threadLink ? { link: options.threadLink(stepThread.id) } : {}),
          }),
    };
    if (run.status === "paused") rows.pausedWorkflows.push(item);
    if (questions?.has(run.runId)) {
      rows.needsPerson.push({ ...item, status: "question" });
    } else if (run.status === "paused") {
      if (run.resumesAt === null) rows.needsPerson.push(item);
      else rows.upcoming.push({ ...item, nextAt: run.resumesAt });
    } else if (
      run.status === "completed" ||
      run.status === "stopped" ||
      run.status === "cancelled"
    ) {
      rows.finished.push(item);
    } else if (run.progress?.step?.kind === "queue" || run.progress?.step?.kind === "sleep") {
      rows.upcoming.push(item);
    } else if (run.status !== "skipped") {
      rows.running.push(item);
    }
  }

  const pullRequests = new Map<string, ControlOverviewItem>();
  for (const pr of rows.pullRequests) {
    const seen = pullRequests.get(pr.id);
    if (seen === undefined || pr.updatedAt > seen.updatedAt) pullRequests.set(pr.id, pr);
  }
  rows.pullRequests = [...pullRequests.values()];
  return projectControlOverview(rows, input);
});

export const readControlOverview = (
  input: ControlOverviewInput = {},
  options: OverviewOptions = {},
) => overviewReads.withPermits(1)(readOverview(input, options));
