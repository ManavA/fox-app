import { ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { Goal, GoalCheck, GoalTurn } from "@t3tools/contracts/goal";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

const StoredGoal = Schema.Struct({
  goal: Goal,
  /** The files when the goal began, as a Git tree. Null outside a repository. */
  base: Schema.NullOr(Schema.String),
  /** The files the results are about. */
  checkedTree: Schema.NullOr(Schema.String),
  /** The last run whose result was checked, and the last one that counted as a turn. */
  checkedRunId: Schema.NullOr(RunId),
  countedRunId: Schema.NullOr(RunId),
  /** Every state that was not good enough; one that comes back is no progress. */
  seen: Schema.Array(Schema.String),
  stalls: Schema.Int,
  failures: Schema.Int,
  /** The agents that had it, so that a stuck one does not get it back. */
  agents: Schema.Array(Schema.String),
  /** The agents that ran out of usage while they had it, and until when. */
  limited: Schema.Array(Schema.Struct({ instanceId: Schema.String, until: Schema.Number })),
  /** What counted before the person resumed it. */
  from: Schema.Struct({ turns: Schema.Int, workedMs: Schema.Int, tokens: Schema.Int }),
  /** Fox ended the last turn at the time or token limit. */
  timeUp: Schema.Boolean,
  /** Saved before it is sent, so a restart sends it once. */
  send: Schema.NullOr(
    Schema.Struct({
      id: Schema.String,
      text: Schema.String,
      modelSelection: Schema.optionalKey(ModelSelection),
      continuesRunId: Schema.optionalKey(RunId),
    }),
  ),
});
export type StoredGoal = typeof StoredGoal.Type;

const GoalJson = Schema.fromJsonString(StoredGoal);
const TurnJson = Schema.fromJsonString(GoalTurn);
const decodeGoal = Schema.decodeUnknownSync(GoalJson);
const encodeGoal = Schema.encodeSync(GoalJson);
const decodeTurn = Schema.decodeUnknownSync(TurnJson);
const encodeTurn = Schema.encodeSync(TurnJson);

interface GoalRecord {
  readonly goal_json: string;
}
const goalsOf = (rows: ReadonlyArray<GoalRecord>) => rows.map((row) => decodeGoal(row.goal_json));

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const open = (row: StoredGoal) =>
    row.goal.status === "reached" || row.goal.status === "stopped" ? 0 : 1;
  return {
    /** Takes the chat's ended goals off it. Fails when it has an open one. */
    add: (row: StoredGoal) =>
      sql.withTransaction(
        sql`UPDATE fox_goals SET dismissed = 1 WHERE thread_id = ${row.goal.threadId} AND open = 0`.pipe(
          Effect.andThen(sql`
            INSERT INTO fox_goals (goal_id, thread_id, project_id, open, updated_at, goal_json)
            VALUES (${row.goal.goalId}, ${row.goal.threadId}, ${row.goal.projectId}, ${open(row)},
              ${row.goal.updatedAt}, ${encodeGoal(row)})
          `),
          Effect.asVoid,
        ),
      ),
    save: (row: StoredGoal) =>
      sql`
        UPDATE fox_goals
        SET open = ${open(row)}, updated_at = ${row.goal.updatedAt}, goal_json = ${encodeGoal(row)}
        WHERE goal_id = ${row.goal.goalId}
      `.pipe(Effect.asVoid),
    get: (goalId: string) =>
      sql<GoalRecord>`SELECT goal_json FROM fox_goals WHERE goal_id = ${goalId}`.pipe(
        Effect.map((rows) => goalsOf(rows)[0]),
      ),
    open: sql<GoalRecord>`SELECT goal_json FROM fox_goals WHERE open = 1 ORDER BY position`.pipe(
      Effect.map(goalsOf),
    ),
    rechecking: sql<GoalRecord>`
      SELECT goal_json FROM fox_goals WHERE json_extract(goal_json, '$.goal.rechecking') = 1
    `.pipe(Effect.map(goalsOf)),
    /** The goal a chat shows. */
    ofThread: (threadId: ThreadId) =>
      sql<GoalRecord>`
        SELECT goal_json FROM fox_goals WHERE thread_id = ${threadId} AND dismissed = 0
        ORDER BY position DESC LIMIT 1
      `.pipe(Effect.map(goalsOf)),
    recent: sql<GoalRecord>`
      SELECT goal_json FROM fox_goals WHERE dismissed = 0 ORDER BY open DESC, position DESC LIMIT 100
    `.pipe(Effect.map(goalsOf)),
    dismiss: (goalId: string) =>
      sql`UPDATE fox_goals SET dismissed = 1 WHERE goal_id = ${goalId} AND open = 0`.pipe(
        Effect.asVoid,
      ),
    lastChecks: (projectId: ProjectId) =>
      sql<GoalRecord>`
        SELECT goal_json FROM fox_goals WHERE project_id = ${projectId}
        ORDER BY position DESC LIMIT 1
      `.pipe(Effect.map((rows): ReadonlyArray<GoalCheck> => goalsOf(rows)[0]?.goal.checks ?? [])),
    addTurn: (goalId: string, turn: GoalTurn) =>
      sql`
        INSERT OR REPLACE INTO fox_goal_turns (goal_id, turn, turn_json)
        VALUES (${goalId}, ${turn.turn}, ${encodeTurn(turn)})
      `.pipe(Effect.asVoid),
    turns: (goalId: string) =>
      sql<{ readonly turn_json: string }>`
        SELECT turn_json FROM fox_goal_turns WHERE goal_id = ${goalId} ORDER BY turn DESC LIMIT 100
      `.pipe(Effect.map((rows) => rows.map((row) => decodeTurn(row.turn_json)).toReversed())),
    /** Workers of this chat that have not ended; they wake it when they do. */
    hasOpenWorkers: (threadId: ThreadId) =>
      sql`
        SELECT 1 FROM swarm_workers WHERE parent_thread_id = ${threadId}
          AND state IN ('queued', 'starting', 'running') LIMIT 1
      `.pipe(Effect.map((rows) => rows.length > 0)),
    /** The open workers that the chat's agent started for this goal, waiting ones first. */
    openWorkersOf: ({ threadId, createdAt }: Goal) =>
      sql<{ readonly worker_id: string }>`
        SELECT worker_id FROM swarm_workers WHERE parent_thread_id = ${threadId}
          AND state IN ('queued', 'starting', 'running') AND created_at >= ${createdAt}
          AND json_extract(task_json, '$.startedByAgent') = 1
        ORDER BY state = 'queued' DESC, position
      `.pipe(Effect.map((rows) => rows.map((row) => row.worker_id))),
  };
});

export type GoalStoreError = SqlError.SqlError;
export class GoalStore extends Context.Service<GoalStore, Effect.Success<typeof make>>()(
  "t3/goals/GoalStore",
) {}
export const layer = Layer.effect(GoalStore, make);

export const nowIso = Effect.map(DateTime.now, DateTime.formatIso);
