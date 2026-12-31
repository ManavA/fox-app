import { type CheckpointRef, RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2CheckpointScope,
  OrchestrationV2DomainEvent,
} from "@t3tools/contracts/orchestrationV2";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Digest from "effect/crypto/Digest";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as CheckpointService from "../orchestration-v2/CheckpointService.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { forkParked } from "../serverActivation.ts";
import * as RunStepStore from "./RunStepStore.ts";
import { SNAPSHOT_LIMITS, snapshotsToDrop, type SnapshotLimits } from "./stepRules.ts";

/** What one step may add. A turn's own checkpoint has a higher limit and still covers the rest. */
const STEP_NEW_OBJECTS_MAX_BYTES = 64 * 1024 * 1024;
// After a capture the folder is left alone for a multiple of its time, so a slow repository
// spends at most a third of the run on snapshots. Steps that end meanwhile share the next one.
const REST_FACTOR = 2;
const REST_MAX_MS = 30_000;
const FAILURES_BEFORE_GIVING_UP = 3;
/** History that is imported or replayed also reports finished steps; its files are long gone. */
const FRESH_STEP_MS = 60_000;
const AGED_THREADS_PER_RUN = 10;

const CHANGES_FILES: ReadonlySet<string> = new Set([
  "command_execution",
  "file_change",
  "dynamic_tool",
  "subagent",
]);
const ENDED: ReadonlySet<string> = new Set(["completed", "failed", "cancelled", "interrupted"]);

export interface FinishedStep {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly itemId: string;
}

/** A slower repository has steps without files. Nothing waits on this: a capture gives way. */
const STEP_BUDGET = "30 seconds";

export class RunStepRecorder extends Context.Service<
  RunStepRecorder,
  {
    readonly record: (step: FinishedStep) => Effect.Effect<void>;
    /** Thins the thread's snapshots once the steps before it are saved. */
    readonly runEnded: (threadId: ThreadId, takenBack: boolean) => Effect.Effect<void>;
    /** Waits until every step recorded so far has its answer. */
    readonly settled: (threadId: ThreadId) => Effect.Effect<void>;
    /** The threads whose steps changed. */
    readonly changes: Effect.Effect<PubSub.Subscription<ThreadId>, never, Scope.Scope>;
    readonly observe: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  }
>()("t3/runSteps/RunStepRecorder") {}

interface RunState {
  readonly runId: RunId;
  readonly ordinal: number;
  readonly scope: OrchestrationV2CheckpointScope;
  readonly excludePaths: ReadonlyArray<string> | undefined;
  readonly key: string;
  /** A finished item is reported again when its output is trimmed or its run ends. */
  readonly known: ReadonlySet<string>;
  seq: number;
  previousRef: CheckpointRef | null;
  failures: number;
}

interface ThreadState {
  pending: Array<FinishedStep>;
  readonly seen: Set<string>;
  run: RunState | null;
  working: boolean;
  tidy: boolean;
}

export const make = Effect.fn("RunStepRecorder.make")(function* (
  options: {
    readonly limits?: SnapshotLimits;
    readonly restFactor?: number;
    readonly newObjectsMaxBytes?: number;
    readonly budget?: Duration.Input;
  } = {},
) {
  const store = yield* RunStepStore.make;
  const checkpoints = yield* CheckpointService.CheckpointServiceV2;
  const checkpointStore = yield* CheckpointStore.CheckpointStore;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const digest = yield* Digest.Digest;
  const scope = yield* Effect.scope;
  const changed = yield* PubSub.sliding<ThreadId>(256);
  const idle = yield* PubSub.sliding<ThreadId>(256);
  const threads = new Map<ThreadId, ThreadState>();
  const limits = options.limits ?? SNAPSHOT_LIMITS;
  const restFactor = options.restFactor ?? REST_FACTOR;

  const openRun = Effect.fn("RunStepRecorder.openRun")(function* (
    threadId: ThreadId,
    runId: RunId,
  ) {
    const run = yield* store.run(threadId, runId);
    if (run === undefined || run.status === "rolled_back") return null;
    const { thread, checkpointScopes } = yield* projections.getThreadRecords(threadId, [
      "checkpointScopes",
    ]);
    // A side chat works in its parent's folder, whose steps are the parent's.
    if (thread.lineage.sideChat === true) return null;
    const root = checkpointScopes.find(
      (candidate) => candidate.kind === "root_run" && candidate.parentScopeId === null,
    );
    if (root === undefined) return null;
    const repositories = yield* checkpoints.repositoryScopes({
      rootScope: root,
      projectId: thread.projectId,
      worktreePath: thread.worktreePath,
    });
    const nested =
      repositories.length === 0
        ? undefined
        : yield* checkpoints.nestedScopePaths([root, ...repositories]);
    const known = yield* store.ofRun(threadId, runId);
    const hash = yield* digest
      .digest(Digest.sha256, new TextEncoder().encode(runId))
      .pipe(Effect.orDie);
    return {
      runId,
      ordinal: run.ordinal,
      scope: root,
      excludePaths: nested?.get(root.id),
      key: Hex.encode(hash).slice(0, 12),
      known: new Set(known.map((row) => row.itemId)),
      seq: known.at(-1)?.seq ?? 0,
      previousRef: known.findLast((row) => row.ref !== null)?.ref ?? null,
      failures: 0,
    } satisfies RunState;
  });

  const save = Effect.fn("RunStepRecorder.save")(function* (
    run: RunState,
    steps: ReadonlyArray<FinishedStep>,
  ) {
    const { threadId } = steps[0]!;
    const capturedAt = yield* Clock.currentTimeMillis;
    const seq = run.seq + 1;
    const base = {
      threadId,
      runId: run.runId,
      cwd: run.scope.cwd,
      reason: null,
      sharedWith: 1,
      changedFiles: 0,
      additions: 0,
      deletions: 0,
      newBytes: 0,
      capturedAt,
    };
    const attempt = Effect.gen(function* () {
      if (run.failures >= FAILURES_BEFORE_GIVING_UP) return { unsaved: "slow" as const };
      if (!(yield* checkpointStore.isGitRepository(run.scope.cwd)))
        return { unsaved: "no_repository" as const };
      return yield* checkpoints.captureStep({
        scope: run.scope,
        runOrdinal: run.ordinal,
        name: `${run.key}-${seq}`,
        startName: `${run.key}-0`,
        previousRef: run.previousRef,
        newObjectsMaxBytes: options.newObjectsMaxBytes ?? STEP_NEW_OBJECTS_MAX_BYTES,
        budget: options.budget ?? STEP_BUDGET,
        ...(run.excludePaths === undefined ? {} : { excludePaths: run.excludePaths }),
      });
    });
    const answer = yield* attempt.pipe(
      Effect.catch((error) =>
        Effect.logWarning("A step's files were not saved", { errorTag: error._tag }).pipe(
          Effect.as({
            unsaved:
              error._tag === "VcsCheckpointSizeLimitError"
                ? ("too_large" as const)
                : error._tag === "StepCaptureYielded"
                  ? ("busy" as const)
                  : ("slow" as const),
          }),
        ),
      ),
    );
    run.seq = seq;
    if ("unsaved" in answer) {
      if (answer.unsaved === "slow") run.failures += 1;
      yield* store.add(
        steps.map((step) => ({
          ...base,
          itemId: step.itemId,
          seq,
          state: "unsaved" as const,
          reason: answer.unsaved,
          ref: null,
        })),
      );
      return;
    }
    run.failures = 0;
    const previousRef = run.previousRef ?? answer.startRef;
    run.previousRef = answer.saved?.ref ?? previousRef;
    const files = answer.saved?.files ?? [];
    yield* store.add([
      ...(answer.startRef === null
        ? []
        : [
            {
              ...base,
              itemId: RunStepStore.RUN_START,
              seq: 0,
              state: "saved" as const,
              ref: answer.startRef,
            },
          ]),
      ...steps.map((step, index) => ({
        ...base,
        itemId: step.itemId,
        seq,
        state: answer.saved === null ? ("same" as const) : ("saved" as const),
        ref: run.previousRef,
        sharedWith: answer.saved === null ? 1 : steps.length,
        changedFiles: files.length,
        additions: files.reduce((total, file) => total + file.additions, 0),
        deletions: files.reduce((total, file) => total + file.deletions, 0),
        newBytes: index === 0 ? (answer.saved?.newBytes ?? 0) : 0,
      })),
    ]);
  });

  const drop = Effect.fn("RunStepRecorder.drop")(function* (threadId: ThreadId, now: number) {
    const [rows, rolledBack] = yield* Effect.all([
      store.savedOfThread(threadId),
      store.rolledBackRuns(threadId),
    ]);
    const undone = rows.filter((row) => rolledBack.has(row.runId));
    const live = rows.filter((row) => !rolledBack.has(row.runId));
    const removed = [...undone, ...snapshotsToDrop(live, limits, now)];
    for (const [cwd, group] of Map.groupBy(removed, (row) => row.cwd)) {
      // A start shared with the turn's own checkpoint is that checkpoint's to delete.
      const own = group.flatMap((row) =>
        row.ref !== null && row.ref.includes("-step-") ? [row.ref] : [],
      );
      yield* checkpointStore.deleteCheckpointRefs({ cwd, checkpointRefs: own });
      yield* store.markRemoved(
        threadId,
        group.flatMap((row) => (row.ref === null ? [] : [row.ref])),
      );
    }
    if (removed.length > 0) yield* PubSub.publish(changed, threadId);
  });

  const tidyUp = Effect.fn("RunStepRecorder.tidyUp")(function* (threadId: ThreadId) {
    const now = yield* Clock.currentTimeMillis;
    yield* drop(threadId, now);
    const aged = yield* store.agedThreads(now - limits.maxAgeMs, AGED_THREADS_PER_RUN);
    yield* Effect.forEach(
      aged.filter((other) => other !== threadId && !threads.has(other)),
      (other) => drop(other, now).pipe(Effect.ignore({ log: "Warn" })),
      { discard: true },
    );
  });

  const work = Effect.fn("RunStepRecorder.work")(function* (
    threadId: ThreadId,
    state: ThreadState,
  ) {
    for (;;) {
      const next = state.pending[0];
      if (next === undefined) {
        if (state.tidy) {
          state.tidy = false;
          yield* tidyUp(threadId).pipe(Effect.ignore({ log: "Warn" }));
          if (state.pending.length > 0 || state.tidy) continue;
          threads.delete(threadId);
        }
        state.working = false;
        yield* PubSub.publish(idle, threadId);
        return;
      }
      const other = state.pending.findIndex((step) => step.runId !== next.runId);
      const steps = state.pending.splice(0, other === -1 ? state.pending.length : other);
      const began = yield* Clock.currentTimeMillis;
      yield* Effect.gen(function* () {
        if (state.run?.runId !== next.runId) state.run = yield* openRun(threadId, next.runId);
        const { run } = state;
        const fresh = run === null ? [] : steps.filter((step) => !run.known.has(step.itemId));
        if (run !== null && fresh.length > 0) yield* save(run, fresh);
      }).pipe(Effect.ignore({ log: "Warn" }));
      yield* PubSub.publish(changed, threadId);
      const took = (yield* Clock.currentTimeMillis) - began;
      if (!state.tidy) yield* Effect.sleep(Math.min(REST_MAX_MS, took * restFactor));
    }
  });

  const stateOf = (threadId: ThreadId) => {
    const existing = threads.get(threadId);
    if (existing !== undefined) return existing;
    const created: ThreadState = {
      pending: [],
      seen: new Set(),
      run: null,
      working: false,
      tidy: false,
    };
    threads.set(threadId, created);
    return created;
  };
  const wake = (threadId: ThreadId, state: ThreadState) =>
    Effect.suspend(() => {
      if (state.working) return Effect.void;
      state.working = true;
      return work(threadId, state).pipe(Effect.forkIn(scope), Effect.asVoid);
    });

  const record: RunStepRecorder["Service"]["record"] = (step) =>
    Effect.suspend(() => {
      const state = stateOf(step.threadId);
      if (state.seen.has(step.itemId)) return Effect.void;
      state.seen.add(step.itemId);
      state.pending.push(step);
      return wake(step.threadId, state);
    });
  const runEnded: RunStepRecorder["Service"]["runEnded"] = (threadId, takenBack) =>
    Effect.suspend(() => {
      // A run without steps saved nothing, so there is nothing to thin.
      const state = takenBack ? stateOf(threadId) : threads.get(threadId);
      if (state === undefined) return Effect.void;
      state.tidy = true;
      return wake(threadId, state);
    });
  const settled: RunStepRecorder["Service"]["settled"] = Effect.fn("RunStepRecorder.settled")(
    function* (threadId) {
      const ended = yield* PubSub.subscribe(idle);
      while (threads.get(threadId)?.working === true) yield* PubSub.take(ended);
    },
    Effect.scoped,
  );

  const observe: RunStepRecorder["Service"]["observe"] = Effect.fn("RunStepRecorder.observe")(
    function* (event) {
      if (event.type === "run.updated") {
        yield* PubSub.publish(changed, event.threadId);
        if (event.payload.status !== "rolled_back" && !ENDED.has(event.payload.status)) return;
        return yield* runEnded(event.threadId, event.payload.status === "rolled_back");
      }
      if (event.type !== "turn-item.updated") return;
      const item = event.payload;
      if (item.runId === null || !RunStepStore.STEP_ITEM_TYPES.has(item.type)) return;
      if (!ENDED.has(item.status) || !CHANGES_FILES.has(item.type)) {
        return yield* PubSub.publish(changed, event.threadId);
      }
      const endedAt = DateTime.toEpochMillis(item.completedAt ?? item.updatedAt);
      if ((yield* Clock.currentTimeMillis) - endedAt > FRESH_STEP_MS) return;
      yield* record({ threadId: event.threadId, runId: item.runId, itemId: item.id });
    },
  );

  return RunStepRecorder.of({
    record,
    runEnded,
    settled,
    observe,
    changes: PubSub.subscribe(changed),
  });
});

/** Follows the live events; steps that end while Fox is closed have no snapshot. */
export const layer = Layer.effect(
  RunStepRecorder,
  Effect.gen(function* () {
    const recorder = yield* make();
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* forkParked(
      orchestrator.streamReactorEvents("withTurnItems").pipe(Stream.runForEach(recorder.observe)),
    );
    return recorder;
  }),
);
