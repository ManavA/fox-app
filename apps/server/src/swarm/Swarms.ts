import { CommandId, MessageId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2Subagent,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import {
  OrchestratorMcpFailure,
  type OrchestratorMcpDelegateTaskInput,
  type OrchestratorMcpDelegatedTaskStatus,
} from "@t3tools/contracts/orchestratorMcp";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type {
  RaceAction,
  RaceStart,
  RaceView,
  Swarm,
  SwarmCounts,
  SwarmSendFailure,
  SwarmTask,
  SwarmWaitReason,
  SwarmWorker,
} from "@t3tools/contracts/swarm";
import { graphemePrefix } from "@t3tools/shared/graphemes";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as CollisionGuard from "../fox/CollisionGuardService.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import * as CommandOutputHub from "../orchestration-v2/CommandOutputHub.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { FoxWorkspace } from "../project/FoxWorkspace.ts";
import { checkRaceResult } from "./RaceChecks.ts";
import { makeRaceGit } from "./RaceGit.ts";
import { suggestRaceWinner } from "./raceComparison.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as SwarmStore from "./SwarmStore.ts";

const WAIT_MAX = "45 seconds";
const MEMORY_RETRY = "15 seconds";
const LAST_LINE_KEPT = 200;
const ACTIVITY_THREADS_KEPT = 512;
const WAIT_RESULT_KEPT = 2_000;
const TASK_KEPT = 120_000;

const STOPPED = "Stopped with its group.";
const LEAD_STOPPED = "The chat that asked for it was stopped or closed.";

export interface WorkerResult {
  readonly workerId: string;
  readonly text: string;
  readonly cut: boolean;
}

export interface SwarmsShape {
  /** Queues the tasks, then starts what fits. Returns the group with only these workers. */
  readonly start: (
    scope: McpInvocationScope,
    input: {
      readonly leadThreadId: ThreadId;
      readonly tasks: ReadonlyArray<SwarmTask>;
      readonly title?: string | undefined;
      readonly race?: { readonly base: string; readonly agents: RaceStart["agents"] };
    },
  ) => Effect.Effect<Swarm, OrchestratorMcpFailure>;
  readonly raceStart: (
    scope: McpInvocationScope,
    input: RaceStart,
  ) => Effect.Effect<Swarm, OrchestratorMcpFailure>;
  readonly raceAction: (
    scope: McpInvocationScope,
    input: RaceAction,
  ) => Effect.Effect<"done" | "confirm-discard", OrchestratorMcpFailure>;
  readonly send: (
    scope: McpInvocationScope,
    input: { readonly workerId: string; readonly message: string },
  ) => Effect.Effect<SwarmWorker, OrchestratorMcpFailure>;
  readonly sendAll: (
    scope: McpInvocationScope,
    input: { readonly swarmId?: string | undefined; readonly message: string },
  ) => Effect.Effect<
    {
      readonly workers: ReadonlyArray<SwarmWorker>;
      readonly failures: ReadonlyArray<SwarmSendFailure>;
    },
    OrchestratorMcpFailure
  >;
  /**
   * Waits until any or all of the caller's workers ended or need an answer. An ended worker counts
   * once. Never fails at the time limit: the group then shows who still works.
   */
  readonly wait: (
    scope: McpInvocationScope,
    input: { readonly swarmId?: string | undefined; readonly until: "any" | "all" },
  ) => Effect.Effect<
    {
      readonly swarm: Swarm;
      readonly results: ReadonlyArray<WorkerResult>;
      readonly timedOut: boolean;
    },
    OrchestratorMcpFailure
  >;
  readonly read: (
    scope: McpInvocationScope,
    workerId: string,
  ) => Effect.Effect<
    { readonly worker: SwarmWorker; readonly result: string | null },
    OrchestratorMcpFailure
  >;
  /** The groups the calling thread is in, or every recent group for a client. */
  readonly list: (
    scope: McpInvocationScope,
    threadId?: ThreadId,
    racesOnly?: boolean,
  ) => Effect.Effect<
    { readonly swarms: ReadonlyArray<Swarm>; readonly running: number; readonly limit: number },
    OrchestratorMcpFailure
  >;
  /** Stops one worker with what it started, or a whole group. */
  readonly stop: (
    scope: McpInvocationScope,
    input: { readonly workerId?: string | undefined; readonly swarmId?: string | undefined },
  ) => Effect.Effect<Swarm, OrchestratorMcpFailure>;
  /** Emits when a group may look different. Subscribed once this returns, so look after it. */
  readonly subscribeChanges: Effect.Effect<Stream.Stream<void>, never, Scope.Scope>;
}

export class Swarms extends Context.Service<Swarms, SwarmsShape>()("t3/swarm/Swarms") {}

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const isFailure = Schema.is(OrchestratorMcpFailure);
const stored = <A, R>(
  effect: Effect.Effect<A, SwarmStore.SwarmStoreError | OrchestratorMcpFailure, R>,
) =>
  effect.pipe(
    Effect.mapError((error) =>
      isFailure(error)
        ? error
        : new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: `The agent group could not be read or saved: ${error.message}`,
          }),
    ),
  );

const oneLine = (text: string) => text.replace(/\s+/gu, " ").trim();
const titleOf = (task: SwarmTask) => task.title ?? graphemePrefix(oneLine(task.task), 80);
const lastLineOf = (text: string | undefined) => {
  const line = text?.trimEnd().split(/\r?\n/u).at(-1)?.trim();
  return line ? graphemePrefix(line, LAST_LINE_KEPT) : null;
};

const endedStateOf = (
  status: OrchestrationV2Subagent["status"] | OrchestratorMcpDelegatedTaskStatus,
): SwarmStore.EndedState | undefined => {
  switch (status) {
    case "completed":
      return "done";
    case "failed":
      return "failed";
    case "cancelled":
    case "interrupted":
      return "stopped";
    default:
      return undefined;
  }
};
const isEnded = (worker: SwarmWorker) =>
  worker.state === "done" || worker.state === "failed" || worker.state === "stopped";
const isSettled = (worker: SwarmWorker) => isEnded(worker) || worker.state === "blocked";

const countsOf = (workers: ReadonlyArray<SwarmWorker>): SwarmCounts => {
  const counts = { queued: 0, working: 0, blocked: 0, done: 0, failed: 0, stopped: 0 };
  for (const worker of workers) counts[worker.state] += 1;
  return counts;
};

const make = Effect.gen(function* () {
  const store = yield* SwarmStore.SwarmStore;
  const guard = Option.getOrUndefined(
    yield* Effect.serviceOption(CollisionGuard.CollisionGuardService),
  );
  const orchestrator = yield* OrchestratorMcpService.OrchestratorMcpService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const settings = yield* ServerSettings.ServerSettingsService;
  const host = yield* HostResources.HostResources;
  const random = yield* SecureRandom.SecureRandom;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const hereId = yield* environment.getEnvironmentId;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const fox = Option.getOrUndefined(yield* Effect.serviceOption(FoxWorkspace));
  const raceGit = yield* makeRaceGit;
  const raceLock = yield* Semaphore.make(1);
  const checkQueue = yield* Queue.sliding<void>(1);
  const wakeChecks = Queue.offer(checkQueue, undefined).pipe(Effect.asVoid);
  const changedFiles = yield* Cache.make({
    capacity: 512,
    timeToLive: "2 seconds",
    lookup: Effect.fn("Swarms.changedFiles")(
      function* (key: string) {
        const [baseCommit, cwd = ""] = key.split("\0", 2);
        const [tracked, untracked] = yield* Effect.all(
          [
            git.execute({
              operation: "swarm.changedFiles.tracked",
              cwd,
              args: [
                "diff",
                "--name-only",
                "--no-ext-diff",
                "--no-renames",
                "-z",
                baseCommit!,
                "--",
              ],
            }),
            git.execute({
              operation: "swarm.changedFiles.untracked",
              cwd,
              args: ["ls-files", "--others", "--exclude-standard", "-z"],
            }),
          ],
          { concurrency: 2 },
        );
        if (tracked.stdoutTruncated || untracked.stdoutTruncated) return null;
        const paths = [...new Set([...tracked.stdout.split("\0"), ...untracked.stdout.split("\0")])]
          .filter((path) => path !== "")
          .sort();
        return { count: paths.length, paths };
      },
      Effect.orElseSucceed(() => null),
    ),
  });
  const localMachine = yield* Effect.cachedWithTTL(
    environment.getDescriptor.pipe(
      Effect.map(({ label, platform }) => ({ label, os: platform.os })),
    ),
    "2 seconds",
  );
  const layerScope = yield* Effect.scope;
  const starting = yield* Semaphore.make(1);
  const wakes = yield* Queue.sliding<void>(1);
  const changed = yield* PubSub.sliding<void>(1);
  const outputChanged = yield* PubSub.sliding<void>(1);
  const output = yield* CommandOutputHub.CommandOutputHub;
  const watchOutput = yield* SubscriptionRef.make(false);
  const activityLines = new Map<ThreadId, string>();
  let activeWorkers = new Set<ThreadId>();
  yield* forkParked(
    SubscriptionRef.changes(watchOutput).pipe(
      Stream.changes,
      Stream.switchMap((active) => (active ? output.activityLines : Stream.empty)),
      Stream.runForEach((frame) =>
        Effect.gen(function* () {
          let updated = false;
          for (const { threadId, text } of frame) {
            if (!activeWorkers.has(threadId) || activityLines.get(threadId) === text) continue;
            activityLines.delete(threadId);
            activityLines.set(threadId, text);
            updated = true;
          }
          while (activityLines.size > ACTIVITY_THREADS_KEPT) {
            const oldest = activityLines.keys().next();
            if (!oldest.done) activityLines.delete(oldest.value);
          }
          if (updated) yield* PubSub.publish(outputChanged, undefined);
        }),
      ),
    ),
  );
  /** Threads inside `wait`, which do nothing until a worker of theirs gets a place. */
  const waitingInTurn = new Map<ThreadId, number>();
  let waitingFor: SwarmWaitReason | null = null;
  let queuedParents: ReadonlySet<ThreadId> = new Set();

  const wake = Queue.offer(wakes, undefined).pipe(Effect.asVoid);
  const announce = PubSub.publish(changed, undefined).pipe(Effect.asVoid);
  const shellOf = (threadId: ThreadId) =>
    threads.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));
  const limits = settings.getSettings.pipe(
    Effect.map((current) => ({
      workers: current.swarmWorkerLimit,
      depth: current.swarmDepthLimit,
    })),
    Effect.mapError((error) => invalid(`The settings could not be read: ${error.message}`)),
  );

  /** Calls the delegation tools as the thread that asked for the worker. */
  const scopeOf = (shell: OrchestrationV2ThreadShell, workerId: string) =>
    ({
      environmentId: hereId,
      capabilities: new Set(["orchestration"] as const),
      issuedAt: 0,
      requestNamespace: `swarm:${workerId}`,
      thread: {
        threadId: shell.id,
        providerSessionId: `swarm:${workerId}`,
        providerInstanceId: shell.providerInstanceId,
      },
      client: undefined,
    }) satisfies McpInvocationScope;

  const depthOf = Effect.fnUntraced(function* (threadId: ThreadId) {
    let depth = 0;
    let shell = yield* shellOf(threadId);
    while (shell?.lineage.relationshipToParent === "subagent" && shell.lineage.parentThreadId) {
      depth += 1;
      shell = yield* shellOf(shell.lineage.parentThreadId);
    }
    return shell?.delegatedFrom == null ? depth : depth + 1;
  });

  const view = Effect.fnUntraced(function* (row: SwarmStore.WorkerRow, includeFiles = false) {
    const shell = row.threadId === null ? null : yield* shellOf(row.threadId);
    return {
      workerId: row.workerId,
      title: titleOf(row.task),
      state:
        row.state === "running"
          ? shell?.pendingRuntimeRequest == null || shell.pendingRuntimeRequest.blocking === false
            ? "working"
            : "blocked"
          : row.state === "starting"
            ? "working"
            : row.state,
      reason: row.reason,
      depth: row.depth,
      parentThreadId: row.parentThreadId,
      environmentId: row.environmentId,
      machine: row.environmentId === hereId ? yield* localMachine : null,
      pendingRequest: shell?.pendingRuntimeRequest ?? null,
      threadId: row.threadId,
      taskId: row.taskId,
      provider: shell?.providerInstanceId ?? row.task.provider ?? null,
      model: shell?.modelSelection.model ?? row.task.model ?? null,
      branch: shell?.branch ?? null,
      changedFiles:
        includeFiles && row.baseCommit !== null && shell?.worktreePath != null
          ? yield* Cache.get(changedFiles, `${row.baseCommit}\0${shell.worktreePath}`)
          : null,
      lastLine:
        (row.state === "running" && row.threadId !== null
          ? activityLines.get(row.threadId)
          : undefined) ?? lastLineOf(shell?.latestVisibleMessage?.text),
      createdAt: row.createdAt,
      startedAt: row.startedAt,
      endedAt: row.endedAt,
    } satisfies SwarmWorker;
  });

  const lastMessageAt = (shell: OrchestrationV2ThreadShell) => {
    const at = shell.latestUserAuthoredMessageAt ?? shell.latestUserMessageAt;
    return at === null ? null : DateTime.formatIso(at);
  };
  const raceView = Effect.fnUntraced(function* (
    race: SwarmStore.RaceState,
    leadThreadId: ThreadId,
    rows: ReadonlyArray<SwarmStore.WorkerRow>,
  ) {
    const lead = race.kept === null ? null : yield* shellOf(leadThreadId);
    const measured = rows.flatMap((row) =>
      row.raceResult == null ? [] : [{ workerId: row.workerId, ...row.raceResult.evidence }],
    );
    const settled = rows.every(
      (row) => row.endedAt !== null && (row.state !== "done" || row.raceResult !== undefined),
    );
    return {
      results: Object.fromEntries(
        rows.flatMap((row) =>
          row.raceResult === undefined ? [] : [[row.workerId, row.raceResult?.evidence ?? null]],
        ),
      ),
      suggestion: settled ? suggestRaceWinner(measured.filter(({ files }) => files > 0)) : null,
      kept: race.kept?.workerId ?? null,
      canUndo:
        !race.undone &&
        lead !== null &&
        lead.activeRunId === null &&
        race.kept?.lastMessageAt === lastMessageAt(lead),
      undone: race.undone,
      cleanupPending: (race.kept?.cleanup.length ?? 0) > 0,
    } satisfies RaceView;
  });

  const swarmView = Effect.fnUntraced(function* (
    swarm: SwarmStore.SwarmRow,
    rows: ReadonlyArray<SwarmStore.WorkerRow>,
    includeFiles = false,
    includeClashes = true,
  ) {
    const workers = yield* Effect.forEach(rows, (row) => view(row, includeFiles), {
      concurrency: 8,
    });
    const counts = countsOf(workers);
    const threadIds = new Set([swarm.leadThreadId, ...workers.map((worker) => worker.threadId)]);
    const clashes = (yield* (
      (includeClashes ? guard?.list : undefined) ?? Effect.succeed([])
    )).filter(({ left, right }) =>
      [...left.threadIds, ...right.threadIds].some((threadId) => threadIds.has(threadId)),
    );
    const { race: state, ...group } = swarm;
    const race = state === null ? {} : { race: yield* raceView(state, swarm.leadThreadId, rows) };
    return {
      ...group,
      ...race,
      environmentId: hereId,
      counts,
      waitingFor: counts.queued === 0 ? null : waitingFor,
      workers,
      ...(clashes.length === 0 ? {} : { clashes }),
    } satisfies Swarm;
  });

  const taskInput = (row: SwarmStore.WorkerRow) => {
    const provider = row.task.provider === "any" ? undefined : row.task.provider;
    const model = row.task.model === "any" ? undefined : row.task.model;
    return {
      task: row.task.task,
      title: titleOf(row.task),
      isolation: row.task.shared === true ? "shared" : "worktree",
      mode: "async",
      clientRequestId: row.workerId,
      target:
        provider === undefined && model === undefined
          ? undefined
          : {
              ...(provider === undefined ? {} : { driverKind: ProviderDriverKind.make(provider) }),
              ...(model === undefined ? {} : { model }),
            },
    } satisfies OrchestratorMcpDelegateTaskInput;
  };

  const startWorker = Effect.fn("Swarms.startWorker")(function* (
    row: SwarmStore.WorkerRow,
    parent: OrchestrationV2ThreadShell,
  ) {
    if (!(yield* store.claim(row.workerId))) return;
    const task = yield* Effect.result(
      Effect.gen(function* () {
        const input = taskInput(row);
        let target = row.raceTarget ?? input.target ?? row.automaticTarget;
        if (target == null) {
          target = yield* orchestrator.selectSwarmWorker(parent.projectId);
          yield* stored(store.setAutomaticTarget(row.workerId, target));
        }
        const race =
          row.raceTarget === null ? null : (yield* stored(store.swarm(row.swarmId)))?.race;
        return yield* orchestrator.delegateTask(scopeOf(parent, row.workerId), {
          ...(race == null ? {} : { quiet: true as const, worktreeBase: race.base }),
          ...input,
          target,
          afterParentRun: true,
          saveWorktreeBase: (commit) => stored(store.setBaseCommit(row.workerId, commit)),
        });
      }),
    );
    if (task._tag === "Failure") {
      yield* store.ended(row.workerId, "failed", task.failure.message);
      return;
    }
    yield* store.started(row.workerId, {
      taskId: task.success.taskId,
      threadId: task.success.childThreadId,
    });
    const ended = endedStateOf(task.success.status);
    if (ended !== undefined) {
      yield* store.ended(row.workerId, ended, null);
      if (row.raceTarget !== null && ended === "done") yield* wakeChecks;
    }
  });
  /**
   * Workers that hold a place. One that only waits for its own workers gives its place up, or a
   * full machine of such workers would stand still.
   */
  const occupied = Effect.fnUntraced(function* (open: ReadonlyArray<SwarmStore.WorkerRow>) {
    const parents = new Set(open.map((row) => row.parentThreadId));
    let count = 0;
    for (const row of open) {
      if (row.state === "queued" || row.environmentId !== hereId) continue;
      if (row.threadId !== null && parents.has(row.threadId)) {
        if (waitingInTurn.has(row.threadId)) continue;
        if ((yield* shellOf(row.threadId))?.activeRunId === null) continue;
      }
      count += 1;
    }
    return count;
  });

  const fillPlaces = Effect.fn("Swarms.fillPlaces")(function* () {
    while (true) {
      const open = yield* store.open;
      activeWorkers = new Set(
        open.flatMap((row) =>
          row.state === "running" && row.threadId !== null && row.environmentId === hereId
            ? [row.threadId]
            : [],
        ),
      );
      for (const threadId of activityLines.keys()) {
        if (!activeWorkers.has(threadId)) activityLines.delete(threadId);
      }
      yield* SubscriptionRef.set(watchOutput, activeWorkers.size > 0);
      const queued = open.filter((row) => row.state === "queued");
      queuedParents = new Set(queued.map((row) => row.parentThreadId));
      const next = queued[0];
      waitingFor = null;
      if (next === undefined) return;
      const parent = yield* shellOf(next.parentThreadId);
      if (
        parent === null ||
        parent.deletedAt !== null ||
        parent.archivedAt !== null ||
        parent.latestRunStopRequested === true
      ) {
        yield* store.dropQueuedBelow(next.parentThreadId, LEAD_STOPPED);
        continue;
      }
      const { workers } = yield* limits;
      if ((yield* occupied(open)) >= workers) {
        waitingFor = "limit";
        return;
      }
      if ((yield* host.readPressure).memory === "severe") {
        waitingFor = "memory";
        yield* wake.pipe(Effect.delay(MEMORY_RETRY), Effect.forkIn(layerScope));
        return;
      }
      yield* startWorker(next, parent);
    }
  });
  // A start that has begun must be recorded, so a caller that goes away does not cut it.
  const fill = starting
    .withPermits(1)(Effect.uninterruptible(fillPlaces()))
    .pipe(Effect.ensuring(announce));

  /** One message to the parent for workers that failed to start after it stopped looking. */
  const tellFailedStarts = Effect.fn("Swarms.tellFailedStarts")(function* (
    before: ReadonlyArray<SwarmStore.WorkerRow>,
  ) {
    for (const queued of before) {
      const row = yield* store.worker(queued.workerId);
      if (row?.state !== "failed" || row.taskId !== null || row.told || row.raceTarget !== null)
        continue;
      const title = titleOf(row.task);
      yield* threads.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`server:swarm-start-failed:${row.workerId}`),
        threadId: row.parentThreadId,
        messageId: MessageId.make(`message:swarm-start-failed:${row.workerId}`),
        text: `Worker ${row.workerId} ("${title}") waited for a place and could not start: ${row.reason ?? "unknown reason"}`,
        notification: {
          source: { kind: "delegated_task", taskIds: [] },
          outcome: "failed",
          summary: `Worker "${title}" could not start`,
        },
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
      });
      yield* store.told([row.workerId]);
    }
  });

  const recordTask = Effect.fnUntraced(function* (
    row: SwarmStore.WorkerRow,
    task: OrchestrationV2Subagent,
  ) {
    const ended = endedStateOf(task.status);
    if (ended === undefined) {
      if (row.state !== "running" && row.state !== "starting") {
        yield* store.resumed(row.workerId, task.id);
      }
      return;
    }
    if (row.taskId === null || row.taskId === task.id) {
      yield* store.ended(row.workerId, ended, null);
      if (row.raceTarget !== null && ended === "done") yield* wakeChecks;
    }
  });

  const follow = Effect.fnUntraced(
    function* (event: OrchestrationV2DomainEvent) {
      if (event.type === "subagent.updated") {
        const task = event.payload;
        if (task.origin !== "app_owned" || task.childThreadId === null) return;
        const row = yield* store.workerOnThread(task.childThreadId);
        if (row === undefined) return;
        yield* recordTask(row, task);
        yield* wake;
        return;
      }
      if (event.type === "turn-item.updated") {
        if (
          event.payload.type === "approval_request" ||
          event.payload.type === "user_input_request"
        ) {
          if ((yield* store.workerOnThread(event.threadId)) !== undefined) yield* announce;
          return;
        }
        if (event.payload.type !== "run_interrupt_request") return;
        const dropped = yield* store.dropQueuedBelow(event.threadId, LEAD_STOPPED);
        if (dropped.length > 0) yield* announce;
        return;
      }
      if (event.type === "runtime-request.updated") return yield* announce;
      if (
        event.type === "message.updated" &&
        event.payload.role === "user" &&
        event.payload.createdBy === "user"
      ) {
        if ((yield* store.swarmsOf(event.threadId)).some((group) => group.race?.kept != null)) {
          yield* announce;
        }
      }
      // A worker that ended its turn to wait for its own workers has given its place up.
      if (event.type === "run.updated" || queuedParents.has(event.threadId)) {
        if (queuedParents.size > 0) yield* wake;
      }
    },
    (effect, event) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("following an agent group failed", { threadId: event.threadId, cause }),
        ),
      ),
  );

  /** What ended while the server was down, or between a write there and the write here. */
  const catchUp = Effect.fn("Swarms.catchUp")(function* () {
    yield* store.requeueCutStarts;
    for (const row of yield* store.open) {
      if (row.state !== "running" || row.taskId === null || row.threadId === null) continue;
      const { subagents } = yield* threads.getThreadRecords(row.parentThreadId, ["subagents"], {
        subagentIds: [row.taskId],
      });
      const task = subagents[0];
      if (task === undefined) yield* store.ended(row.workerId, "stopped", "Its chat was deleted.");
      else yield* recordTask(row, task);
    }
  });

  yield* forkParked(
    Stream.runForEach(threads.streamReactorEvents("withTurnItems"), follow).pipe(
      Effect.catchCause((cause) => Effect.logWarning("agent group events ended", { cause })),
    ),
  );
  yield* forkParked(
    catchUp().pipe(
      Effect.andThen(wakeChecks),
      Effect.catchCause((cause) =>
        Effect.logWarning("agent groups could not catch up after a restart", { cause }),
      ),
      Effect.andThen(wake),
      Effect.andThen(
        Effect.forever(
          Queue.take(wakes).pipe(
            Effect.andThen(store.open),
            Effect.map((open) => open.filter((row) => row.state === "queued")),
            Effect.tap(() => fill),
            Effect.flatMap(tellFailedStarts),
            Effect.catchCause((cause) =>
              Effect.logWarning("starting waiting workers failed", { cause }),
            ),
          ),
        ),
      ),
    ),
  );
  yield* forkParked(
    Stream.runForEach(settings.streamChanges, () => (queuedParents.size > 0 ? wake : Effect.void)),
  );

  const requireSwarm = Effect.fnUntraced(function* (scope: McpInvocationScope, swarmId?: string) {
    const caller = scope.thread?.threadId;
    const swarm =
      swarmId !== undefined
        ? yield* stored(store.swarm(swarmId))
        : caller === undefined
          ? undefined
          : (yield* stored(store.swarmsOf(caller)))[0];
    if (swarm === undefined) {
      return yield* invalid(
        swarmId === undefined ? "This chat has no agent group yet." : `No agent group ${swarmId}.`,
      );
    }
    const rows = yield* stored(store.workersOf(swarm.swarmId));
    const role =
      caller === undefined || caller === swarm.leadThreadId
        ? ("lead" as const)
        : rows.some((row) => row.threadId === caller)
          ? ("worker" as const)
          : undefined;
    if (role === undefined) return yield* invalid(`No agent group ${swarm.swarmId} in this chat.`);
    return { swarm, rows, role, caller };
  });

  /** Only the lead, the worker that started it, or the person may steer a worker. */
  const requireWorker = Effect.fnUntraced(function* (scope: McpInvocationScope, workerId: string) {
    const row = yield* stored(store.worker(workerId));
    const caller = scope.thread?.threadId;
    if (row !== undefined) {
      if (caller === undefined || row.parentThreadId === caller) return row;
      if ((yield* stored(store.swarm(row.swarmId)))?.leadThreadId === caller) return row;
    }
    return yield* invalid(`No worker ${workerId} of this chat.`);
  });

  const resultOf = Effect.fnUntraced(function* (
    scope: McpInvocationScope,
    row: SwarmStore.WorkerRow,
  ) {
    if (row.taskId === null) return null;
    const parent = yield* shellOf(row.parentThreadId);
    if (parent === null) return null;
    // Reading a result as the parent delivers it, so the parent is not woken by it again.
    const task = yield* scope.thread?.threadId === row.parentThreadId
      ? orchestrator.taskStatus(scope, row.taskId)
      : orchestrator.peekTask(scopeOf(parent, row.workerId), row.taskId);
    return task.summary;
  });

  const start: SwarmsShape["start"] = Effect.fn("Swarms.start")(function* (scope, input) {
    const lead = yield* shellOf(input.leadThreadId);
    if (lead === null || lead.deletedAt !== null || lead.archivedAt !== null) {
      return yield* invalid(`Chat ${input.leadThreadId} was not found, or is archived.`);
    }
    if (lead.latestRunId === null) {
      return yield* invalid("Send this chat a message first. Its agent leads the group.");
    }
    const { depth: deepest } = yield* limits;
    const depth = (yield* depthOf(lead.id)) + 1;
    if (depth > deepest) {
      return yield* invalid(
        `Workers here may go ${deepest} deep, and this agent is a worker at depth ${depth - 1}. Do the task yourself.`,
      );
    }
    const asWorker = yield* stored(store.workerOnThread(lead.id));
    const workerGroup =
      asWorker === undefined ? undefined : yield* stored(store.swarm(asWorker.swarmId));
    const latest = (yield* stored(store.swarmsOf(lead.id)))[0];
    const joins =
      input.race !== undefined
        ? undefined
        : workerGroup?.race === null
          ? workerGroup.swarmId
          : latest !== undefined &&
              latest.race === null &&
              latest.stoppedAt === null &&
              (yield* stored(store.workersOf(latest.swarmId))).some((row) => row.endedAt === null)
            ? latest.swarmId
            : undefined;
    const swarmId = joins ?? `swarm-${yield* random.uuidV4()}`;
    if (joins === undefined) {
      yield* stored(
        store.addSwarm({
          swarmId,
          leadThreadId: lead.id,
          title: input.title ?? lead.title,
          ...(input.race === undefined
            ? {}
            : { race: { base: input.race.base, kept: null, undone: false } }),
        }),
      );
    }
    const added = yield* Effect.forEach(input.tasks, (task, index) => {
      const agent = input.race?.agents[index];
      return Effect.map(random.uuidV4(), (id) => ({
        workerId: `worker-${id}`,
        swarmId,
        parentThreadId: lead.id,
        depth,
        environmentId: hereId,
        task,
        ...(agent === undefined
          ? {}
          : { raceTarget: { providerInstanceId: agent.instanceId, model: agent.model } }),
      }));
    });
    yield* stored(store.addWorkers(added));
    yield* stored(fill);
    const ids = new Set(added.map((worker) => worker.workerId));
    const { swarm, rows } = yield* requireSwarm({ ...scope, thread: undefined }, swarmId);
    const own = rows.filter((row) => ids.has(row.workerId));
    yield* stored(
      store.told(own.filter((row) => row.state === "failed").map((row) => row.workerId)),
    );
    return yield* swarmView(swarm, own);
  });

  const sendWorker = Effect.fnUntraced(function* (
    scope: McpInvocationScope,
    row: SwarmStore.WorkerRow,
    message: string,
    mode: "auto" | "queue",
  ) {
    if (row.state === "queued") {
      const task = `${row.task.task}\n\n${message}`;
      if (task.length > TASK_KEPT) return yield* invalid("The task would be too long.");
      if (yield* stored(store.setTask(row.workerId, { ...row.task, task }))) {
        return yield* view({ ...row, task: { ...row.task, task } });
      }
    }
    if (row.threadId === null) {
      return yield* invalid(
        row.state === "starting"
          ? "This worker is starting. Try again in a moment."
          : "This worker never started. Start a new one.",
      );
    }
    yield* orchestrator.sendToThread(scope, {
      threadId: row.threadId,
      message,
      mode,
    });
    return yield* view((yield* stored(store.worker(row.workerId))) ?? row);
  });

  const send: SwarmsShape["send"] = Effect.fn("Swarms.send")(function* (scope, input) {
    return yield* starting
      .withPermits(1)(
        Effect.flatMap(requireWorker(scope, input.workerId), (row) =>
          sendWorker(scope, row, input.message, "auto"),
        ),
      )
      .pipe(Effect.ensuring(announce));
  });

  const sendAll: SwarmsShape["sendAll"] = Effect.fn("Swarms.sendAll")(function* (scope, input) {
    return yield* starting
      .withPermits(1)(
        Effect.gen(function* () {
          const { rows, role } = yield* requireSwarm(scope, input.swarmId);
          if (role !== "lead") return yield* invalid("Only the lead can message the whole group.");
          const workers: SwarmWorker[] = [];
          const failures: SwarmSendFailure[] = [];
          for (const row of rows) {
            if (row.endedAt !== null) continue;
            const sent = yield* Effect.result(
              Effect.gen(function* () {
                const current = yield* stored(store.worker(row.workerId));
                if (current === undefined || current.endedAt !== null) return null;
                return yield* sendWorker(scope, current, input.message, "queue");
              }),
            );
            if (sent._tag === "Failure")
              failures.push({ workerId: row.workerId, reason: sent.failure.message });
            else if (sent.success !== null) workers.push(sent.success);
          }
          return { workers, failures };
        }),
      )
      .pipe(Effect.ensuring(announce));
  });

  const wait: SwarmsShape["wait"] = Effect.fn("Swarms.wait")(function* (scope, input) {
    const { swarm, caller } = yield* requireSwarm(scope, input.swarmId);
    const look = Effect.gen(function* () {
      const rows = (yield* stored(store.workersOf(swarm.swarmId))).filter(
        (row) => caller === undefined || row.parentThreadId === caller,
      );
      const now = yield* swarmView(swarm, rows);
      const told = new Set(rows.filter((row) => row.told).map((row) => row.workerId));
      const news = now.workers.filter(
        (worker) => isSettled(worker) && (worker.state === "blocked" || !told.has(worker.workerId)),
      );
      const settled = now.workers.every(isSettled);
      return {
        now,
        rows,
        news,
        settled,
        ready: settled || (input.until === "any" && news.length > 0),
      };
    });
    const looked = yield* Effect.scoped(
      Effect.gen(function* () {
        // Subscribed before the first look, so a change between the two is not missed.
        const changes = yield* PubSub.subscribe(changed);
        const first = yield* look;
        if (first.ready) return Option.some(first);
        if (caller !== undefined) {
          yield* Effect.acquireRelease(
            Effect.sync(() => waitingInTurn.set(caller, (waitingInTurn.get(caller) ?? 0) + 1)),
            () =>
              Effect.sync(() => {
                const left = (waitingInTurn.get(caller) ?? 1) - 1;
                if (left > 0) waitingInTurn.set(caller, left);
                else waitingInTurn.delete(caller);
              }),
          );
          yield* wake;
        }
        return yield* Stream.fromSubscription(changes).pipe(
          Stream.mapEffect(() => look),
          Stream.filter(({ ready }) => ready),
          Stream.runHead,
          Effect.timeoutOption(WAIT_MAX),
          Effect.map(Option.flatten),
        );
      }),
    );
    const { now, rows, news } = Option.isSome(looked) ? looked.value : yield* look;
    const ended = new Set(news.filter(isEnded).map((worker) => worker.workerId));
    const results = yield* Effect.forEach(
      rows.filter((row) => ended.has(row.workerId)),
      (row) =>
        resultOf(scope, row).pipe(
          Effect.map((text) =>
            text === null
              ? []
              : [
                  {
                    workerId: row.workerId,
                    text: graphemePrefix(text, WAIT_RESULT_KEPT),
                    cut: text.length > WAIT_RESULT_KEPT,
                  },
                ],
          ),
        ),
      { concurrency: 4 },
    );
    if (caller !== undefined) yield* stored(store.told([...ended]));
    return { swarm: now, results: results.flat(), timedOut: Option.isNone(looked) };
  });

  const read: SwarmsShape["read"] = Effect.fn("Swarms.read")(function* (scope, workerId) {
    const row = yield* requireWorker(scope, workerId);
    const worker = yield* view(row, scope.thread === undefined);
    const result = isEnded(worker) ? yield* resultOf(scope, row) : null;
    if (isEnded(worker) && scope.thread?.threadId === row.parentThreadId) {
      yield* stored(store.told([workerId]));
    }
    return { worker, result };
  });

  const list: SwarmsShape["list"] = Effect.fn("Swarms.list")(function* (
    scope,
    threadId,
    racesOnly = false,
  ) {
    const of = scope.thread?.threadId ?? threadId;
    const swarms = yield* stored(of === undefined ? store.recent : store.swarmsOf(of));
    const running = racesOnly ? 0 : yield* occupied(yield* stored(store.open));
    return {
      swarms: yield* Effect.forEach(
        racesOnly
          ? swarms.filter((swarm) => swarm.race !== null && swarm.leadThreadId === of)
          : swarms,
        (swarm) =>
          Effect.flatMap(stored(store.workersOf(swarm.swarmId)), (rows) =>
            swarmView(swarm, rows, !racesOnly && scope.thread === undefined, !racesOnly),
          ),
      ),
      running,
      limit: racesOnly ? 0 : (yield* limits).workers,
    };
  });

  const stopRunning = Effect.fnUntraced(function* (row: SwarmStore.WorkerRow) {
    const parent = yield* shellOf(row.parentThreadId);
    if (row.taskId === null || parent === null) return;
    yield* orchestrator.cancelTask(scopeOf(parent, row.workerId), {
      taskId: row.taskId,
      reason: STOPPED,
    });
    yield* stored(store.ended(row.workerId, "stopped", STOPPED));
    yield* stored(store.told([row.workerId]));
  });

  const stop: SwarmsShape["stop"] = Effect.fn("Swarms.stop")(function* (scope, input) {
    if (input.workerId !== undefined) {
      const row = yield* requireWorker(scope, input.workerId);
      // Under the start lock, so a worker is either still queued or has its task.
      yield* starting.withPermits(1)(
        Effect.gen(function* () {
          const current = (yield* stored(store.worker(row.workerId))) ?? row;
          if (current.threadId !== null) {
            yield* stored(store.dropQueuedBelow(current.threadId, STOPPED));
          }
          if (current.state === "queued") {
            yield* stored(store.ended(current.workerId, "stopped", STOPPED));
            yield* stored(store.told([current.workerId]));
          } else if (current.state === "running") yield* stopRunning(current);
        }),
      );
      yield* wake;
      yield* announce;
      const { swarm, rows } = yield* requireSwarm({ ...scope, thread: undefined }, row.swarmId);
      return yield* swarmView(
        swarm,
        rows.filter((other) => other.workerId === row.workerId),
      );
    }
    const { swarm, role } = yield* requireSwarm(scope, input.swarmId);
    if (role !== "lead") {
      return yield* invalid("Only the group's lead can stop it. Pass `worker` to stop your own.");
    }
    const failures = yield* starting.withPermits(1)(
      Effect.gen(function* () {
        yield* stored(store.stopSwarm(swarm.swarmId, STOPPED));
        const running = (yield* stored(store.workersOf(swarm.swarmId)))
          .filter((row) => row.state === "running")
          .toSorted((a, b) => a.depth - b.depth);
        return yield* Effect.forEach(running, (row) =>
          stopRunning(row).pipe(
            Effect.as([]),
            Effect.catch((error) => Effect.succeed([`${titleOf(row.task)}: ${error.message}`])),
          ),
        );
      }),
    );
    yield* wake;
    yield* announce;
    if (failures.flat().length > 0) {
      return yield* new OrchestratorMcpFailure({
        code: "task_not_cancellable",
        message: `Waiting workers were dropped, but these still run. ${failures.flat().join(" ")}`,
      });
    }
    const after = yield* requireSwarm({ ...scope, thread: undefined }, swarm.swarmId);
    return yield* swarmView(after.swarm, after.rows);
  });

  const raceStart: SwarmsShape["raceStart"] = Effect.fn("Swarms.raceStart")(
    function* (scope, input) {
      if (fox === undefined) return yield* invalid("Racing is unavailable on this server.");
      const lead = yield* shellOf(input.leadThreadId);
      if (lead === null) return yield* invalid("Open a project chat to start a race.");
      if (lead.activeRunId !== null)
        return yield* invalid("Wait for this chat to finish before starting a race.");
      const cwd = yield* fox
        .resolve({ projectId: lead.projectId, threadId: lead.id })
        .pipe(Effect.mapError(() => invalid("Open a Git project to start a race.")));
      const base = yield* raceGit.cleanBase(cwd);
      return yield* start(scope, {
        leadThreadId: lead.id,
        title: titleOf({ task: input.task }),
        tasks: input.agents.map(({ model }) => ({ task: input.task, model })),
        race: { base, agents: input.agents },
      });
    },
  );

  const measureRace = Effect.fn("Swarms.measureRace")(function* (row: SwarmStore.WorkerRow) {
    const group = yield* store.swarm(row.swarmId);
    const child = row.threadId === null ? null : yield* shellOf(row.threadId);
    if (
      group?.race == null ||
      group.stoppedAt !== null ||
      child?.worktreePath == null ||
      fox === undefined
    ) {
      return yield* store.raceResult(row.workerId, null);
    }
    const { base } = group.race;
    const result = yield* Effect.gen(function* () {
      const { tree, files, lines } = yield* raceGit.snapshot(child.worktreePath!, base);
      const checks =
        files === 0
          ? { checks: "none" as const, callers: null, failedChecks: [] }
          : yield* checkRaceResult(fox, child.worktreePath!, base);
      return { tree, evidence: { files, lines, ...checks } };
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not compare a race result", {
          workerId: row.workerId,
          error,
        }).pipe(Effect.as(null)),
      ),
    );
    yield* store.raceResult(row.workerId, result);
    yield* announce;
  });

  yield* forkParked(
    Effect.forever(
      Queue.take(checkQueue).pipe(
        Effect.andThen(store.uncheckedRacers),
        Effect.flatMap((rows) =>
          Effect.forEach(rows, (row) => raceLock.withPermits(1)(measureRace(row)), {
            discard: true,
          }),
        ),
        Effect.catchCause((cause) => Effect.logWarning("Race checks could not finish", { cause })),
      ),
    ),
  );

  const raceAction: SwarmsShape["raceAction"] = Effect.fn("Swarms.raceAction")(
    function* (scope, input) {
      if (fox === undefined) return yield* invalid("Racing is unavailable on this server.");
      const { swarm, rows } = yield* requireSwarm(scope, input.swarmId);
      const race = swarm.race;
      if (race === null || swarm.leadThreadId !== input.leadThreadId) {
        return yield* invalid("This race does not belong to this chat.");
      }
      const lead = yield* shellOf(input.leadThreadId);
      if (lead === null || lead.activeRunId !== null) {
        return yield* invalid("Wait until this chat is idle.");
      }
      const cwd = yield* fox
        .resolve({ projectId: lead.projectId, threadId: lead.id })
        .pipe(Effect.mapError(() => invalid("This chat's checkout is unavailable.")));
      if (input.action.type === "undo") {
        if (race.undone || race.kept === null || race.kept.lastMessageAt !== lastMessageAt(lead)) {
          return yield* invalid("Undo is available until the next message.");
        }
        yield* raceGit.undo(cwd, race.base, race.kept.tree);
        yield* stored(store.updateRace(swarm.swarmId, { ...race, undone: true }));
        yield* announce;
        return "done" as const;
      }
      const { workerId, discard } = input.action;
      let kept = race.kept;
      if (kept !== null && (kept.workerId !== workerId || kept.cleanup.length === 0)) {
        return yield* invalid("This race already has a result.");
      }
      if (kept === null) {
        const winner = rows.find((row) => row.workerId === workerId);
        const result = winner?.raceResult;
        if (
          result == null ||
          result.evidence.files === 0 ||
          race.undone ||
          winner?.state !== "done"
        ) {
          return yield* invalid("There are no changes to keep from this result.");
        }
        const selected = winner.threadId === null ? null : yield* shellOf(winner.threadId);
        if (
          selected?.worktreePath == null ||
          selected.activeRunId !== null ||
          (yield* raceGit.snapshot(selected.worktreePath, race.base)).tree !== result.tree
        ) {
          return yield* invalid(
            "The selected checkout changed after comparison. Review its changes in the worker chat.",
          );
        }
        if ((yield* raceGit.cleanBase(cwd)) !== race.base) {
          return yield* invalid(
            "This branch moved after the race started. Review the worker's changes before applying them.",
          );
        }
        if (!discard) {
          for (const row of rows) {
            if (row.workerId === workerId) continue;
            const child = row.threadId === null ? null : yield* shellOf(row.threadId);
            if (
              child?.worktreePath != null &&
              (child.activeRunId !== null ||
                (yield* raceGit.hasDiscardableWork(child.worktreePath, race.base)))
            ) {
              return "confirm-discard" as const;
            }
          }
        }
        const stopped = yield* stop(scope, { swarmId: swarm.swarmId });
        yield* raceGit.keep(cwd, race.base, result.tree);
        kept = {
          workerId,
          tree: result.tree,
          lastMessageAt: lastMessageAt(lead),
          discard,
          cleanup: stopped.workers
            .filter((row) => row.workerId !== workerId && row.threadId !== null)
            .map((row) => row.workerId),
        };
        yield* stored(store.updateRace(swarm.swarmId, { ...race, kept }));
        yield* announce;
      }
      const failed = [];
      for (const workerId of kept.cleanup) {
        const row = yield* stored(store.worker(workerId));
        const child = row?.threadId == null ? null : yield* shellOf(row.threadId);
        if (child?.worktreePath == null) continue;
        const path = child.worktreePath;
        if (path === cwd || child.activeRunId !== null) {
          failed.push(workerId);
          continue;
        }
        const removal = yield* git
          .removeWorktree({ cwd, path, force: kept.discard })
          .pipe(Effect.result);
        if (removal._tag === "Failure") {
          failed.push(workerId);
          yield* Effect.logWarning("Could not remove race checkout", {
            workerId,
            error: removal.failure,
          });
        }
      }
      yield* stored(
        store.updateRace(swarm.swarmId, { ...race, kept: { ...kept, cleanup: failed } }),
      );
      yield* announce;
      if (failed.length !== 0) {
        return yield* invalid(
          "The result was kept. Some worktrees could not be removed. Try cleanup again.",
        );
      }
      return "done" as const;
    },
    (effect) => raceLock.withPermits(1)(Effect.uninterruptible(effect)),
  );

  return {
    start,
    raceStart,
    raceAction,
    send,
    sendAll,
    wait,
    read,
    list,
    stop,
    subscribeChanges: Effect.gen(function* () {
      const state = yield* PubSub.subscribe(changed);
      const activity = yield* PubSub.subscribe(outputChanged);
      return Stream.merge(Stream.fromSubscription(state), Stream.fromSubscription(activity));
    }),
  } satisfies SwarmsShape;
});

export const layer = Layer.effect(Swarms, make).pipe(
  Layer.provide(SwarmStore.layer),
  Layer.provide(OrchestratorMcpService.layer),
);
