import { CommandId, MessageId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2Subagent,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import {
  OrchestratorMcpFailure,
  type OrchestratorMcpDelegateTaskInput,
} from "@t3tools/contracts/orchestratorMcp";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type {
  Swarm,
  SwarmCounts,
  SwarmTask,
  SwarmWaitReason,
  SwarmWorker,
} from "@t3tools/contracts/swarm";
import { graphemePrefix } from "@t3tools/shared/graphemes";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SwarmStore from "./SwarmStore.ts";

const WAIT_MAX = "45 seconds";
const MEMORY_RETRY = "15 seconds";
const LAST_LINE_KEPT = 200;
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
    },
  ) => Effect.Effect<Swarm, OrchestratorMcpFailure>;
  readonly send: (
    scope: McpInvocationScope,
    input: { readonly workerId: string; readonly message: string },
  ) => Effect.Effect<SwarmWorker, OrchestratorMcpFailure>;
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
  status: OrchestrationV2Subagent["status"],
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
  const orchestrator = yield* OrchestratorMcpService.OrchestratorMcpService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const settings = yield* ServerSettings.ServerSettingsService;
  const host = yield* HostResources.HostResources;
  const random = yield* SecureRandom.SecureRandom;
  const hereId = yield* Effect.flatMap(
    ServerEnvironment.ServerEnvironment,
    (environment) => environment.getEnvironmentId,
  );
  const layerScope = yield* Effect.scope;
  const starting = yield* Semaphore.make(1);
  const wakes = yield* Queue.sliding<void>(1);
  const changed = yield* PubSub.sliding<void>(1);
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

  const view = Effect.fnUntraced(function* (row: SwarmStore.WorkerRow) {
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
      threadId: row.threadId,
      taskId: row.taskId,
      provider: shell?.providerInstanceId ?? row.task.provider ?? null,
      model: shell?.modelSelection.model ?? row.task.model ?? null,
      branch: shell?.branch ?? null,
      lastLine: lastLineOf(shell?.latestVisibleMessage?.text),
      createdAt: row.createdAt,
      startedAt: row.startedAt,
      endedAt: row.endedAt,
    } satisfies SwarmWorker;
  });

  const swarmView = Effect.fnUntraced(function* (
    swarm: SwarmStore.SwarmRow,
    rows: ReadonlyArray<SwarmStore.WorkerRow>,
  ) {
    const workers = yield* Effect.forEach(rows, view, { concurrency: 8 });
    const counts = countsOf(workers);
    return {
      ...swarm,
      environmentId: hereId,
      counts,
      waitingFor: counts.queued === 0 ? null : waitingFor,
      workers,
    } satisfies Swarm;
  });

  const taskInput = (row: SwarmStore.WorkerRow) =>
    ({
      task: row.task.task,
      title: titleOf(row.task),
      isolation: row.task.shared === true ? "shared" : "worktree",
      mode: "async",
      clientRequestId: row.workerId,
      ...(row.task.provider === undefined && row.task.model === undefined
        ? {}
        : {
            target: {
              ...(row.task.provider === undefined
                ? {}
                : { driverKind: ProviderDriverKind.make(row.task.provider) }),
              ...(row.task.model === undefined ? {} : { model: row.task.model }),
            },
          }),
    }) satisfies OrchestratorMcpDelegateTaskInput;

  const startWorker = Effect.fn("Swarms.startWorker")(function* (
    row: SwarmStore.WorkerRow,
    parent: OrchestrationV2ThreadShell,
  ) {
    if (!(yield* store.claim(row.workerId))) return;
    const task = yield* Effect.result(
      orchestrator.delegateTask(scopeOf(parent, row.workerId), {
        ...taskInput(row),
        afterParentRun: true,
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
      if (row?.state !== "failed" || row.taskId !== null || row.told) continue;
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
        if (event.payload.type !== "run_interrupt_request") return;
        const dropped = yield* store.dropQueuedBelow(event.threadId, LEAD_STOPPED);
        if (dropped.length > 0) yield* announce;
        return;
      }
      if (event.type === "runtime-request.updated") return yield* announce;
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
    const latest = (yield* stored(store.swarmsOf(lead.id)))[0];
    const joins =
      asWorker !== undefined
        ? asWorker.swarmId
        : latest !== undefined &&
            latest.stoppedAt === null &&
            (yield* stored(store.workersOf(latest.swarmId))).some((row) => row.endedAt === null)
          ? latest.swarmId
          : undefined;
    const swarmId = joins ?? `swarm-${yield* random.uuidV4()}`;
    if (joins === undefined) {
      yield* stored(
        store.addSwarm({ swarmId, leadThreadId: lead.id, title: input.title ?? lead.title }),
      );
    }
    const added = yield* Effect.forEach(input.tasks, (task) =>
      Effect.map(random.uuidV4(), (id) => ({
        workerId: `worker-${id}`,
        swarmId,
        parentThreadId: lead.id,
        depth,
        environmentId: hereId,
        task,
      })),
    );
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

  const send: SwarmsShape["send"] = Effect.fn("Swarms.send")(function* (scope, input) {
    const row = yield* requireWorker(scope, input.workerId);
    if (row.state === "queued") {
      const task = `${row.task.task}\n\n${input.message}`;
      if (task.length > TASK_KEPT) return yield* invalid("The task would be too long.");
      if (yield* stored(store.setTask(row.workerId, { ...row.task, task }))) {
        return yield* view({ ...row, task: { ...row.task, task } });
      }
    }
    const current = (yield* stored(store.worker(row.workerId))) ?? row;
    if (current.threadId === null) {
      return yield* invalid(
        current.state === "starting"
          ? "This worker is starting. Try again in a moment."
          : "This worker never started. Start a new one.",
      );
    }
    yield* orchestrator.sendToThread(scope, {
      threadId: current.threadId,
      message: input.message,
    });
    return yield* view((yield* stored(store.worker(row.workerId))) ?? current);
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
    const worker = yield* view(row);
    const result = isEnded(worker) ? yield* resultOf(scope, row) : null;
    if (isEnded(worker) && scope.thread?.threadId === row.parentThreadId) {
      yield* stored(store.told([workerId]));
    }
    return { worker, result };
  });

  const list: SwarmsShape["list"] = Effect.fn("Swarms.list")(function* (scope, threadId) {
    const of = scope.thread?.threadId ?? threadId;
    const swarms = yield* stored(of === undefined ? store.recent : store.swarmsOf(of));
    const running = yield* occupied(yield* stored(store.open));
    return {
      swarms: yield* Effect.forEach(swarms, (swarm) =>
        Effect.flatMap(stored(store.workersOf(swarm.swarmId)), (rows) => swarmView(swarm, rows)),
      ),
      running,
      limit: (yield* limits).workers,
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

  return {
    start,
    send,
    wait,
    read,
    list,
    stop,
    subscribeChanges: Effect.map(PubSub.subscribe(changed), Stream.fromSubscription),
  } satisfies SwarmsShape;
});

export const layer = Layer.effect(Swarms, make).pipe(
  Layer.provide(SwarmStore.layer),
  Layer.provide(OrchestratorMcpService.layer),
);
