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
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Commander } from "../commander/Commander.ts";
import { ScheduledTaskService } from "../scheduledTasks/ScheduledTaskService.ts";
import { Workflows } from "../workflows/Workflows.ts";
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
    const items = [...(rows[key] ?? [])].sort(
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
  readonly threadLink?: (id: ThreadId, title: string) => string;
  readonly includeWorkflows?: boolean;
  readonly threadVisible?: (thread: OrchestrationV2ThreadShell) => boolean;
  readonly taskVisible?: (task: ScheduledTask) => boolean;
}

const short = (text: string) => Array.from(text.replace(/\s+/g, " ").trim()).slice(0, 160).join("");
const running = new Set(["preparing", "starting", "running", "waiting"]);
const ended = new Set(["completed", "failed", "interrupted", "cancelled", "rolled_back"]);

function addThread(
  rows: MutableRows,
  shell: OrchestrationV2ThreadShell,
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
    ...(threadLink ? { link: threadLink(shell.id, short(shell.title)) } : {}),
  };
  if (shell.pendingRuntimeRequest !== null) {
    rows.needsPerson.push({ ...thread, status: shell.pendingRuntimeRequest.kind });
  } else if ((shell.pendingGuestMessageCount ?? 0) > 0) {
    rows.needsPerson.push({ ...thread, status: "guest_message" });
  } else if (shell.hasActionableProposedPlan) {
    rows.needsPerson.push({ ...thread, status: "proposed_plan" });
  } else if (
    running.has(thread.status) ||
    backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks ?? [])
  ) {
    rows.running.push({
      ...thread,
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
      link: pr.url,
      status: pr.snapshot.isDraft ? "draft" : "open",
      updatedAt: pr.snapshot.updatedAt ?? pr.linkedAt,
    });
  }
}

export const readControlOverview = Effect.fn("readControlOverview")(function* (
  input: ControlOverviewInput = {},
  options: OverviewOptions = {},
) {
  const threads = yield* ThreadManagementService;
  const scheduled = yield* ScheduledTaskService;
  const workflows = yield* Effect.serviceOption(Workflows);
  const commander = yield* Effect.serviceOption(Commander);
  const projectId = input.projectId;
  const scoped = projectId !== undefined || options.threadVisible !== undefined;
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
        ...(scoped && workflowService !== undefined ? {} : { location: "active" }),
        ...(projectId ? { projectId } : {}),
      }),
      scheduled: scheduled.list(),
      workflowSnapshot: workflowService?.overview ?? Effect.undefined,
      plans: Option.getOrUndefined(commander)?.list ?? Effect.succeed([]),
    },
    { concurrency: 2 },
  ).pipe(
    Effect.tapError((cause) => Effect.logDebug("Could not read the Control Fox overview.", cause)),
    Effect.mapError(
      () =>
        new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: "Could not read the Control Fox overview.",
        }),
    ),
  );
  const visibleShells = summary.snapshot.threads.filter(
    (shell) => shell.deletedAt === null && (options.threadVisible?.(shell) ?? true),
  );
  const shells = visibleShells.filter((shell) => shell.archivedAt === null);
  for (const shell of shells) addThread(rows, shell, options.threadLink);
  const queue = yield* Effect.forEach(
    shells.filter(
      (shell) =>
        shell.handoffBlocked || shell.status === "queued" || shell.activityRunStatus != null,
    ),
    (shell) =>
      threads
        .getProjectThreadRecords({ projectId: shell.projectId, threadId: shell.id }, ["runs"], {
          runStatuses: ["queued"],
        })
        .pipe(
          Effect.match({
            onFailure: () => [],
            onSuccess: ({ runs }) =>
              runs.map((run): ControlOverviewItem => ({
                id: run.id,
                kind: "queue",
                threadId: shell.id,
                projectId: shell.projectId,
                title: short(shell.title),
                status: "queued",
                updatedAt: DateTime.formatIso(shell.updatedAt),
                ...(options.threadLink
                  ? { link: options.threadLink(shell.id, short(shell.title)) }
                  : {}),
              })),
          }),
        ),
    { concurrency: 2 },
  );
  rows.upcoming.push(...queue.flat());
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
      ...(task.threadId === null ? {} : { threadId: task.threadId }),
      ...(task.nextRunAt === null ? {} : { nextAt: task.nextRunAt }),
    });
  }

  const visibleThreadIds = new Set(shells.map(({ id }) => id));
  for (const plan of summary.plans) {
    if (
      plan.state === "off" ||
      (projectId !== undefined && plan.body.when.project !== projectId) ||
      (options.threadVisible !== undefined &&
        (plan.threadId === null || !visibleThreadIds.has(plan.threadId)))
    )
      continue;
    const item: ControlOverviewItem = {
      id: plan.planId,
      kind: "plan",
      title: short(plan.body.title),
      status: plan.state,
      projectId: plan.body.when.project,
      updatedAt: plan.updatedAt,
      ...(plan.threadId === null ? {} : { threadId: plan.threadId }),
    };
    if (plan.state === "draft" || plan.state === "paused") rows.needsPerson.push(item);
    if (plan.state === "paused") continue;
    const activeRun = plan.runs.find(({ state }) => state !== "ended");
    if (activeRun?.state === "running") {
      rows.running.push({ ...item, status: "running" });
    } else {
      rows.upcoming.push(activeRun?.state === "queued" ? { ...item, status: "queued" } : item);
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
    if (scoped && stepThread === undefined) continue;
    const item: ControlOverviewItem = {
      id: run.runId,
      kind: "workflow",
      title: short(run.title || run.workflow),
      status: run.status,
      updatedAt: run.updatedAt,
      ...(run.progress === undefined ? {} : { progress: run.progress }),
      ...(stepThread === undefined
        ? {}
        : {
            threadId: stepThread.id,
            projectId: stepThread.projectId,
            ...(options.threadLink
              ? { link: options.threadLink(stepThread.id, short(stepThread.title)) }
              : {}),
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
