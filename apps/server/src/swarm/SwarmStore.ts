import { EnvironmentId, MessageId, NodeId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpTarget } from "@t3tools/contracts/orchestratorMcp";
import {
  RaceEffort,
  RaceEvidence,
  type RaceStatus,
  SwarmPlace,
  SwarmTask,
  RaceKeptFolder,
} from "@t3tools/contracts/swarm";
import type { SwarmRunOn } from "@t3tools/contracts/settings";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as DueHint from "../scheduling/DueHint.ts";
import type * as SqlError from "effect/sql/SqlError";

import type { RaceMember } from "./raceClashes.ts";

/** `starting` is a worker whose start may or may not have been accepted when the server ended. */
export type WorkerRowState = "queued" | "starting" | "running" | "done" | "failed" | "stopped";
export type EndedState = Extract<WorkerRowState, "done" | "failed" | "stopped">;

const RaceState = Schema.Struct({
  messageId: Schema.optionalKey(MessageId),
  base: Schema.String,
  /** `base` holds files that were not committed, so the copies start from it uncommitted. */
  snapshot: Schema.optionalKey(Schema.Literal(true)),
  kept: Schema.NullOr(
    Schema.Struct({
      workerId: Schema.String,
      tree: Schema.String,
      lastMessageAt: Schema.NullOr(Schema.String),
      cleanup: Schema.Array(Schema.String),
      discard: Schema.Boolean,
      /** Folders that stay for ignored files that exist only there. */
      keptFolders: Schema.optionalKey(Schema.Array(RaceKeptFolder)),
      /** The addition to take back. Results kept before Fox noted it cannot be undone. */
      homeId: Schema.optionalKey(Schema.String),
    }),
  ),
  undone: Schema.Boolean,
});
export type RaceState = typeof RaceState.Type;
const RaceResult = Schema.NullOr(
  Schema.Struct({
    tree: Schema.String,
    evidence: RaceEvidence,
    checkOutput: Schema.optionalKey(Schema.String),
  }),
);
export type RaceResult = typeof RaceResult.Type;
/** What the worker does, with what only Fox may say about it. */
const StoredTask = SwarmTask.mapFields((fields) => ({
  ...fields,
  startedByUser: Schema.optionalKey(Schema.Literal(true)),
  /** The agent of the parent chat asked for it, not a person or another program. */
  startedByAgent: Schema.optionalKey(Schema.Literal(true)),
  /** The model it should get. Set when it starts on another computer, which may lack it. */
  wantedModel: Schema.optionalKey(Schema.String),
}));
export type StoredTask = typeof StoredTask.Type;
const RaceJson = Schema.fromJsonString(RaceState);
const RaceResultJson = Schema.fromJsonString(RaceResult);

const decodeRace = Schema.decodeSync(RaceJson);
const encodeRace = Schema.encodeSync(RaceJson);
const decodeRaceResult = Schema.decodeSync(RaceResultJson);
const encodeRaceResult = Schema.encodeSync(RaceResultJson);

export interface SwarmRow {
  readonly race: RaceState | null;
  readonly swarmId: string;
  readonly leadThreadId: ThreadId;
  readonly title: string;
  readonly createdAt: string;
  readonly stoppedAt: string | null;
  readonly runOn: SwarmRunOn;
}

export interface WorkerRow {
  readonly raceTarget: RaceTarget | null;
  readonly raceResult: RaceResult | undefined;
  readonly workerId: string;
  readonly swarmId: string;
  readonly parentThreadId: ThreadId;
  readonly depth: number;
  readonly environmentId: EnvironmentId;
  readonly task: StoredTask;
  readonly state: WorkerRowState;
  readonly reason: string | null;
  readonly placementReason: string | null;
  readonly places: ReadonlyArray<SwarmPlace> | null;
  /** The parent has seen how it ended. */
  readonly told: boolean;
  readonly pendingStop: boolean;
  readonly returnedBranch: string | null;
  readonly resultChecked: boolean;
  readonly threadId: ThreadId | null;
  readonly taskId: NodeId | null;
  readonly baseCommit: string | null;
  readonly automaticTarget: OrchestratorMcpTarget | null;
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly endedAt: string | null;
}

interface SwarmRecord {
  readonly race_json: string | null;
  readonly swarm_id: string;
  readonly lead_thread_id: string;
  readonly title: string;
  readonly created_at: string;
  readonly stopped_at: string | null;
  readonly run_on: string | null;
}
interface WorkerRecord {
  readonly race_target_json: string | null;
  readonly race_result_json: string | null;
  readonly worker_id: string;
  readonly swarm_id: string;
  readonly parent_thread_id: string;
  readonly depth: number | bigint;
  readonly environment_id: string;
  readonly task_json: string;
  readonly state: WorkerRowState;
  readonly reason: string | null;
  readonly placement_reason: string | null;
  readonly places_json: string | null;
  readonly told: number | bigint;
  readonly pending_stop: number | bigint;
  readonly returned_branch: string | null;
  readonly result_checked: number | bigint;
  readonly thread_id: string | null;
  readonly task_id: string | null;
  readonly base_commit: string | null;
  readonly automatic_target_json: string | null;
  readonly created_at: string;
  readonly started_at: string | null;
  readonly ended_at: string | null;
}

const PlacesJson = Schema.fromJsonString(Schema.Array(SwarmPlace));
const encodePlaces = Schema.encodeSync(PlacesJson);
const decodePlaces = Schema.decodeUnknownSync(PlacesJson);
const TaskJson = Schema.fromJsonString(StoredTask);
const RaceTarget = OrchestratorMcpTarget.mapFields((fields) => ({
  ...fields,
  effort: Schema.optionalKey(RaceEffort),
}));
type RaceTarget = typeof RaceTarget.Type;
const RaceTargetJson = Schema.fromJsonString(RaceTarget);
const encodeRaceTarget = Schema.encodeSync(RaceTargetJson);
const decodeRaceTarget = Schema.decodeUnknownSync(RaceTargetJson);
const TargetJson = Schema.fromJsonString(OrchestratorMcpTarget);
const encodeTarget = Schema.encodeSync(TargetJson);
const decodeTarget = Schema.decodeUnknownSync(TargetJson);
const encodeTask = Schema.encodeSync(TaskJson);
const decodeTask = Schema.decodeUnknownSync(TaskJson);

const swarmOf = (row: SwarmRecord): SwarmRow => ({
  race: row.race_json == null ? null : decodeRace(row.race_json),
  swarmId: row.swarm_id,
  leadThreadId: ThreadId.make(row.lead_thread_id),
  title: row.title,
  createdAt: row.created_at,
  stoppedAt: row.stopped_at,
  runOn: row.run_on,
});
const workerOf = (row: WorkerRecord): WorkerRow => ({
  raceTarget: row.race_target_json == null ? null : decodeRaceTarget(row.race_target_json),
  raceResult: row.race_result_json == null ? undefined : decodeRaceResult(row.race_result_json),
  workerId: row.worker_id,
  swarmId: row.swarm_id,
  parentThreadId: ThreadId.make(row.parent_thread_id),
  depth: Number(row.depth),
  environmentId: EnvironmentId.make(row.environment_id),
  task: decodeTask(row.task_json),
  state: row.state,
  reason: row.reason,
  placementReason: row.placement_reason,
  places: row.places_json === null ? null : decodePlaces(row.places_json),
  told: Number(row.told) === 1,
  pendingStop: Number(row.pending_stop) === 1,
  returnedBranch: row.returned_branch,
  resultChecked: Number(row.result_checked) === 1,
  threadId: row.thread_id === null ? null : ThreadId.make(row.thread_id),
  taskId: row.task_id === null ? null : NodeId.make(row.task_id),
  baseCommit: row.base_commit,
  automaticTarget:
    row.automatic_target_json === null ? null : decodeTarget(row.automatic_target_json),
  createdAt: row.created_at,
  startedAt: row.started_at,
  endedAt: row.ended_at,
});

const now = Effect.map(DateTime.now, DateTime.formatIso);

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const workers = (rows: ReadonlyArray<WorkerRecord>) => rows.map(workerOf);
  const remoteRunning = DueHint.make();

  return {
    /** Idle while no worker runs on another computer. */
    remoteRunning,
    addSwarm: (
      swarm: Pick<SwarmRow, "swarmId" | "leadThreadId" | "title"> & { readonly race?: RaceState },
    ) =>
      Effect.flatMap(
        now,
        (at) => sql`
          INSERT INTO swarms (swarm_id, lead_thread_id, title, created_at, race_json)
          VALUES (${swarm.swarmId}, ${swarm.leadThreadId}, ${swarm.title}, ${at}, ${swarm.race === undefined ? null : encodeRace(swarm.race)})
        `,
      ).pipe(Effect.asVoid),
    addWorkers: (
      added: ReadonlyArray<
        Pick<
          WorkerRow,
          "workerId" | "swarmId" | "parentThreadId" | "depth" | "environmentId" | "task"
        > & { readonly raceTarget?: RaceTarget }
      >,
    ) =>
      Effect.flatMap(now, (at) =>
        sql.withTransaction(
          Effect.forEach(
            added,
            (worker) => sql`
              INSERT INTO swarm_workers (
                worker_id, swarm_id, parent_thread_id, depth, environment_id, task_json, state,
                created_at, race_target_json
              ) VALUES (
                ${worker.workerId}, ${worker.swarmId}, ${worker.parentThreadId}, ${worker.depth},
                ${worker.environmentId}, ${encodeTask(worker.task)}, 'queued', ${at},
                ${worker.raceTarget === undefined ? null : encodeRaceTarget(worker.raceTarget)}
              )
            `,
            { discard: true },
          ),
        ),
      ),
    updateRace: (swarmId: string, race: RaceState) =>
      sql`UPDATE swarms SET race_json = ${encodeRace(race)} WHERE swarm_id = ${swarmId}`.pipe(
        Effect.asVoid,
      ),
    raceResult: (workerId: string, result: RaceResult) =>
      sql`UPDATE swarm_workers SET race_result_json = ${encodeRaceResult(result)} WHERE worker_id = ${workerId}`.pipe(
        Effect.asVoid,
      ),
    uncheckedRacers: sql<WorkerRecord>`
      SELECT w.* FROM swarm_workers AS w JOIN swarms AS s ON s.swarm_id = w.swarm_id
      WHERE s.race_json IS NOT NULL AND s.stopped_at IS NULL AND w.state = 'done' AND w.race_result_json IS NULL
      ORDER BY w.position
    `.pipe(Effect.map(workers)),
    swarm: (swarmId: string) =>
      sql<SwarmRecord>`SELECT * FROM swarms WHERE swarm_id = ${swarmId}`.pipe(
        Effect.map((rows) => rows.map(swarmOf)[0]),
      ),
    /** The swarms a thread leads or works in, newest first. */
    swarmsOf: (environmentId: EnvironmentId, threadId: ThreadId) =>
      sql<SwarmRecord>`
        SELECT * FROM swarms
        WHERE lead_thread_id = ${threadId}
          OR swarm_id IN (
            SELECT swarm_id FROM swarm_workers
            WHERE environment_id = ${environmentId} AND thread_id = ${threadId}
          )
        ORDER BY created_at DESC, rowid DESC LIMIT 20
      `.pipe(Effect.map((rows) => rows.map(swarmOf))),
    raceStatuses: sql<{ readonly thread_id: string; readonly status: RaceStatus }>`
      SELECT s.lead_thread_id AS thread_id,
        CASE WHEN MAX(s.stopped_at IS NULL AND w.state IN ('queued', 'starting', 'running')) THEN 'working' ELSE 'choose' END AS status
      FROM swarms AS s
      JOIN swarm_workers AS w ON w.swarm_id = s.swarm_id
      JOIN orchestration_v2_projection_threads AS lead ON lead.thread_id = s.lead_thread_id
      WHERE s.race_json IS NOT NULL AND lead.deleted_at IS NULL AND lead.archived_at IS NULL
        AND (json_extract(s.race_json, '$.kept') IS NULL OR json_extract(s.race_json, '$.undone') = 1)
      GROUP BY s.lead_thread_id
      HAVING MAX(s.stopped_at IS NULL AND w.state IN ('queued', 'starting', 'running')) OR MAX(
        w.state = 'done' AND (
          (s.stopped_at IS NULL AND w.race_result_json IS NULL) OR (
            json_extract(w.race_result_json, '$.evidence.files') > 0
            AND json_extract(w.race_result_json, '$.evidence.checkReason') IS NOT 'checkout-changed'
            AND EXISTS (
              SELECT 1 FROM orchestration_v2_projection_threads AS child
              WHERE child.thread_id = w.thread_id AND child.deleted_at IS NULL AND child.archived_at IS NULL
            )
          )
        )
      )
      ORDER BY thread_id
    `.pipe(
      Effect.map((rows) =>
        rows.map(({ thread_id, status }) => ({ threadId: ThreadId.make(thread_id), status })),
      ),
    ),
    recent: sql<SwarmRecord>`
      SELECT * FROM swarms ORDER BY created_at DESC, rowid DESC LIMIT 50
    `.pipe(Effect.map((rows) => rows.map(swarmOf))),
    workersOf: (swarmId: string) =>
      sql<WorkerRecord>`
        SELECT * FROM swarm_workers WHERE swarm_id = ${swarmId} ORDER BY position
      `.pipe(Effect.map(workers)),
    worker: (workerId: string) =>
      sql<WorkerRecord>`SELECT * FROM swarm_workers WHERE worker_id = ${workerId}`.pipe(
        Effect.map((rows) => workers(rows)[0]),
      ),
    workerOnThread: (environmentId: EnvironmentId, threadId: ThreadId) =>
      sql<WorkerRecord>`
        SELECT * FROM swarm_workers WHERE environment_id = ${environmentId} AND thread_id = ${threadId}
      `.pipe(Effect.map((rows) => workers(rows)[0])),
    /** The threads of every race: its rivals, with the subagents and side chats they started. */
    raceMemberships: (environmentId: EnvironmentId) =>
      sql<{ readonly thread_id: string; readonly swarm_id: string; readonly racer_id: string }>`
        WITH RECURSIVE racing(thread_id, swarm_id, racer_id) AS (
          SELECT thread_id, swarm_id, thread_id FROM swarm_workers
          WHERE environment_id = ${environmentId} AND thread_id IS NOT NULL AND race_target_json IS NOT NULL
          UNION
          SELECT child.thread_id, racing.swarm_id, racing.racer_id
          FROM racing
          JOIN orchestration_v2_projection_threads AS parent ON parent.thread_id = racing.thread_id
          JOIN orchestration_v2_projection_threads AS child
            ON CASE WHEN json_valid(child.payload_json) THEN json_extract(child.payload_json, '$.lineage.rootThreadId') END
              = json_extract(parent.payload_json, '$.lineage.rootThreadId')
          WHERE json_extract(child.payload_json, '$.lineage.parentThreadId') = racing.thread_id
            AND (
              json_extract(child.payload_json, '$.lineage.relationshipToParent') = 'subagent'
              OR json_extract(child.payload_json, '$.lineage.sideChat') = 1
            )
        )
        SELECT thread_id, swarm_id, racer_id FROM racing
      `.pipe(
        Effect.map(
          (rows): ReadonlyMap<ThreadId, RaceMember> =>
            new Map(
              rows.map(({ thread_id, swarm_id, racer_id }) => [
                ThreadId.make(thread_id),
                { race: swarm_id, racer: ThreadId.make(racer_id) },
              ]),
            ),
        ),
      ),

    /** Queued, starting and running workers, in the order they were asked for. */
    open: sql<WorkerRecord>`
      SELECT * FROM swarm_workers WHERE state IN ('queued', 'starting', 'running') ORDER BY position
    `.pipe(Effect.map(workers)),
    /** Workers that never started, and whose lead has not heard why. */
    untoldStartFailures: sql<WorkerRecord>`
      SELECT * FROM swarm_workers
      WHERE state = 'failed' AND told = 0 AND task_id IS NULL AND race_target_json IS NULL
      ORDER BY position
    `.pipe(Effect.map(workers)),
    isIncoming: (threadId: ThreadId) =>
      sql`
        SELECT thread_id FROM orchestration_v2_projection_threads
        WHERE thread_id = ${threadId} AND deleted_at IS NULL AND archived_at IS NULL
          AND json_extract(payload_json, '$.delegatedFrom.swarmWorker') = 1
      `.pipe(Effect.map((rows) => rows.length > 0)),
    incoming: (threadId?: ThreadId) =>
      sql<{ readonly count: number | bigint }>`
      SELECT COUNT(*) AS count FROM orchestration_v2_projection_threads AS thread
      WHERE thread.deleted_at IS NULL AND thread.archived_at IS NULL
        AND thread.thread_id IN (
          SELECT thread_id FROM orchestration_v2_projection_runs
          WHERE status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
        )
        AND json_extract(thread.payload_json, '$.delegatedFrom.swarmWorker') = 1
        ${threadId === undefined ? sql`` : sql`AND thread.thread_id = ${threadId}`}
    `.pipe(Effect.map((rows) => Number(rows[0]?.count ?? 0))),
    stopIncoming: (threadId: ThreadId) =>
      sql`INSERT OR IGNORE INTO swarm_cancelled_launches (thread_id) VALUES (${threadId})`.pipe(
        Effect.asVoid,
      ),
    incomingStopped: (threadId: ThreadId) =>
      sql`SELECT thread_id FROM swarm_cancelled_launches WHERE thread_id = ${threadId}`.pipe(
        Effect.map((rows) => rows.length > 0),
      ),
    pendingStops: sql<WorkerRecord>`SELECT * FROM swarm_workers WHERE pending_stop = 1`.pipe(
      Effect.map(workers),
    ),
    requestStop: (workerId: string) =>
      sql`UPDATE swarm_workers SET pending_stop = 1 WHERE worker_id = ${workerId}`.pipe(
        Effect.asVoid,
      ),
    recordStop: (workerId: string, reason: string) =>
      Effect.flatMap(
        now,
        (at) => sql`
          UPDATE swarm_workers
          SET pending_stop = 0, state = 'stopped', reason = ${reason},
              ended_at = COALESCE(ended_at, ${at}), told = 1
          WHERE worker_id = ${workerId} AND pending_stop = 1
        `,
      ).pipe(Effect.asVoid),
    pendingResults: (here: EnvironmentId) =>
      sql<WorkerRecord>`
        SELECT * FROM swarm_workers
        WHERE state = 'done' AND result_checked = 0 AND environment_id <> ${here}
      `.pipe(Effect.map(workers)),
    recordResult: (
      workerId: string,
      taskId: NodeId | null,
      branch: string | null,
      reason: string | null,
    ) =>
      sql`
        UPDATE swarm_workers SET result_checked = 1, returned_branch = ${branch}, reason = ${reason}
        WHERE worker_id = ${workerId} AND task_id IS ${taskId} AND state = 'done'
      `.pipe(Effect.asVoid),
    stopQueued: (environmentId: EnvironmentId, workerId: string, reason: string) =>
      Effect.flatMap(
        now,
        (at) => sql`
          UPDATE swarm_workers
          SET state = 'stopped', reason = ${reason}, ended_at = ${at}, told = 1,
            pending_stop = CASE
              WHEN environment_id NOT IN (${environmentId}, 'any') AND base_commit IS NOT NULL THEN 1 ELSE 0
            END
          WHERE worker_id = ${workerId} AND state = 'queued'
        `,
      ).pipe(Effect.asVoid),
    /** A start that was cut off is repeated. Its command id makes the repeat a replay. */
    requeueCutStarts: sql`
      UPDATE swarm_workers SET state = 'queued' WHERE state = 'starting'
    `.pipe(Effect.asVoid),
    /** False when it was stopped while it waited. */
    claim: (workerId: string) =>
      sql<{ readonly worker_id: string }>`
        UPDATE swarm_workers SET state = 'starting'
        WHERE worker_id = ${workerId} AND state = 'queued' RETURNING worker_id
      `.pipe(Effect.map((rows) => rows.length === 1)),
    requeue: (workerId: string, reason: string) =>
      sql`
        UPDATE swarm_workers SET state = 'queued', reason = ${reason}
        WHERE worker_id = ${workerId} AND state = 'starting'
      `.pipe(Effect.asVoid),
    setRunOn: (swarmId: string, runOn: SwarmRunOn) =>
      sql`UPDATE swarms SET run_on = ${runOn} WHERE swarm_id = ${swarmId}`.pipe(Effect.asVoid),
    place: (
      workerId: string,
      environmentId: EnvironmentId,
      reason: string | null,
      places: ReadonlyArray<SwarmPlace>,
    ) =>
      sql`
        UPDATE swarm_workers
        SET environment_id = ${environmentId}, placement_reason = ${reason},
          places_json = ${encodePlaces(places)}
        WHERE worker_id = ${workerId} AND state = 'starting'
      `.pipe(Effect.asVoid),
    setAutomaticTarget: (workerId: string, target: OrchestratorMcpTarget) =>
      sql`
        UPDATE swarm_workers SET automatic_target_json = ${encodeTarget(target)}
        WHERE worker_id = ${workerId} AND state = 'starting'
      `.pipe(Effect.asVoid),
    setBaseCommit: (workerId: string, baseCommit: string) =>
      sql`
        UPDATE swarm_workers SET base_commit = ${baseCommit}
        WHERE worker_id = ${workerId} AND state = 'starting'
      `.pipe(Effect.asVoid),
    notPlaced: (workerId: string, reason: string | null, places: ReadonlyArray<SwarmPlace>) =>
      sql`
        UPDATE swarm_workers
        SET placement_reason = ${reason}, places_json = ${encodePlaces(places)}
        WHERE worker_id = ${workerId} AND state = 'queued'
      `.pipe(Effect.asVoid),
    started: (
      workerId: string,
      task: { readonly taskId: NodeId; readonly threadId: ThreadId | null },
    ) =>
      Effect.flatMap(
        now,
        (at) => sql`
          UPDATE swarm_workers
          SET task_id = ${task.taskId}, thread_id = ${task.threadId}, started_at = ${at}, reason = NULL,
            state = CASE state WHEN 'starting' THEN 'running' ELSE state END
          WHERE worker_id = ${workerId}
        `,
      ).pipe(Effect.ensuring(remoteRunning.invalidate), Effect.asVoid),
    /** Only an open worker ends, so a late report cannot change how it ended. */
    ended: (workerId: string, state: EndedState, reason: string | null) =>
      Effect.flatMap(
        now,
        (at) => sql`
          UPDATE swarm_workers SET state = ${state}, reason = ${reason}, ended_at = ${at}
          WHERE worker_id = ${workerId} AND pending_stop = 0 AND state IN ('queued', 'starting', 'running')
        `,
      ).pipe(Effect.asVoid),
    /** A follow-up made a finished worker work again, as a new task of its parent. */
    resumed: (workerId: string, taskId: NodeId) =>
      sql`
        UPDATE swarm_workers
        SET state = 'running', task_id = ${taskId}, reason = NULL, ended_at = NULL,
            told = 0, result_checked = 0, returned_branch = NULL
        WHERE worker_id = ${workerId} AND pending_stop = 0 AND task_id IS NOT ${taskId}
      `.pipe(Effect.ensuring(remoteRunning.invalidate), Effect.asVoid),
    setTask: (workerId: string, task: StoredTask) =>
      sql<{ readonly worker_id: string }>`
        UPDATE swarm_workers SET task_json = ${encodeTask(task)}
        WHERE worker_id = ${workerId} AND state = 'queued' RETURNING worker_id
      `.pipe(Effect.map((rows) => rows.length === 1)),
    told: (workerIds: ReadonlyArray<string>) =>
      workerIds.length === 0
        ? Effect.void
        : sql`UPDATE swarm_workers SET told = 1 WHERE ${sql.in("worker_id", workerIds)}`.pipe(
            Effect.asVoid,
          ),
    /** Stops what waits below a thread, also below the workers it started. */
    dropQueuedBelow: (environmentId: EnvironmentId, threadId: ThreadId, reason: string) =>
      Effect.flatMap(
        now,
        (at) => sql<{ readonly worker_id: string }>`
          WITH RECURSIVE below(thread_id) AS (
            SELECT ${threadId}
            UNION
            SELECT swarm_workers.thread_id FROM swarm_workers
            JOIN below ON swarm_workers.parent_thread_id = below.thread_id
            WHERE swarm_workers.environment_id = ${environmentId}
              AND swarm_workers.thread_id IS NOT NULL
          )
          UPDATE swarm_workers
          SET state = 'stopped', reason = ${reason}, ended_at = ${at}, told = 1,
            pending_stop = CASE
              WHEN environment_id NOT IN (${environmentId}, 'any') AND base_commit IS NOT NULL THEN 1 ELSE 0
            END
          WHERE state = 'queued' AND parent_thread_id IN (SELECT thread_id FROM below)
          RETURNING worker_id
        `,
      ).pipe(Effect.map((rows) => rows.map((row) => row.worker_id))),
    stopSwarm: (environmentId: EnvironmentId, swarmId: string, reason: string) =>
      Effect.flatMap(now, (at) =>
        sql.withTransaction(
          Effect.andThen(
            sql`UPDATE swarms SET stopped_at = ${at} WHERE swarm_id = ${swarmId}`,
            sql`
              UPDATE swarm_workers
              SET state = 'stopped', reason = ${reason}, ended_at = ${at}, told = 1,
                pending_stop = CASE
                  WHEN environment_id NOT IN (${environmentId}, 'any') AND base_commit IS NOT NULL THEN 1 ELSE 0
                END
              WHERE swarm_id = ${swarmId} AND state = 'queued'
            `,
          ),
        ),
      ).pipe(Effect.asVoid),
  };
});

type SwarmStoreShape = Effect.Success<typeof make>;
export type SwarmStoreError = SqlError.SqlError;

export class SwarmStore extends Context.Service<SwarmStore, SwarmStoreShape>()(
  "t3/swarm/SwarmStore",
) {}

export const layer = Layer.effect(SwarmStore, make);
