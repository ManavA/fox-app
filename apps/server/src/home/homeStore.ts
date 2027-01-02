import { type ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { HomeKind } from "@t3tools/contracts/home";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { HomeOperation } from "./homeGit.ts";

const OperationJson = Schema.fromJsonString(HomeOperation);
const encodeOperation = Schema.encodeSync(OperationJson);
const decodeOperation = Schema.decodeSync(OperationJson);
const PathsJson = Schema.fromJsonString(Schema.Array(Schema.String));
const encodePaths = Schema.encodeSync(PathsJson);
const decodePaths = Schema.decodeSync(PathsJson);

export type HomeState = "adding" | "added" | "undoing" | "undone";
export interface HomeRow {
  readonly id: string;
  readonly threadId: ThreadId;
  /** `fit` puts the project's files into the copy; the others bring the copy's files home. */
  readonly kind: HomeKind | "fit";
  readonly state: HomeState;
  readonly base: string;
  readonly result: string;
  readonly files: number;
  readonly operation: HomeOperation;
  readonly undo: HomeOperation | null;
  readonly hooksNotRun: ReadonlyArray<string>;
  readonly createdAt: string;
}
export interface HomeCopy {
  readonly threadId: ThreadId;
  readonly worktreePath: string;
  readonly start: string;
  readonly base: string;
  /** Files the agent was asked to settle, until it did. */
  readonly fit: ReadonlyArray<string> | null;
}

interface Record {
  readonly operation_id: string;
  readonly thread_id: string;
  readonly kind: HomeRow["kind"];
  readonly state: HomeState;
  readonly base: string;
  readonly result: string;
  readonly files: number | bigint;
  readonly operation_json: string;
  readonly undo_json: string | null;
  readonly hooks_json: string | null;
  readonly created_at: string;
}

const rowOf = (row: Record): HomeRow => ({
  id: row.operation_id,
  threadId: ThreadId.make(row.thread_id),
  kind: row.kind,
  state: row.state,
  base: row.base,
  result: row.result,
  files: Number(row.files),
  operation: decodeOperation(row.operation_json),
  undo: row.undo_json === null ? null : decodeOperation(row.undo_json),
  hooksNotRun: row.hooks_json === null ? [] : decodePaths(row.hooks_json),
  createdAt: row.created_at,
});

export interface PeerRun {
  readonly threadId: ThreadId;
  readonly title: string;
  readonly runId: string;
  readonly startedAt: string;
  readonly endedAt: string | null;
  /** This chat's own agents work in its name. */
  readonly family: boolean;
  readonly scopeId: string | null;
  readonly ordinal: number;
}

export const makeHomeStore = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return {
    begin: (row: Omit<HomeRow, "state" | "undo">) =>
      sql`
        INSERT INTO home_operations
          (operation_id, thread_id, kind, state, base, result, files, operation_json, hooks_json, created_at)
        VALUES (${row.id}, ${row.threadId}, ${row.kind}, 'adding', ${row.base}, ${row.result},
          ${row.files}, ${encodeOperation(row.operation)},
          ${row.hooksNotRun.length === 0 ? null : encodePaths(row.hooksNotRun)}, ${row.createdAt})
      `.pipe(Effect.asVoid),
    beginUndo: (id: string, undo: HomeOperation) =>
      sql`UPDATE home_operations SET state = 'undoing', undo_json = ${encodeOperation(undo)}
        WHERE operation_id = ${id}`.pipe(Effect.asVoid),
    settle: (id: string, state: "added" | "undone") =>
      sql`UPDATE home_operations SET state = ${state} WHERE operation_id = ${id}`.pipe(
        Effect.asVoid,
      ),
    forget: (id: string) =>
      sql`DELETE FROM home_operations WHERE operation_id = ${id}`.pipe(Effect.asVoid),
    open: sql<Record>`
      SELECT * FROM home_operations WHERE state IN ('adding', 'undoing') ORDER BY created_at
    `.pipe(Effect.map((rows) => rows.map(rowOf))),
    operation: (id: string) =>
      sql<Record>`SELECT * FROM home_operations WHERE operation_id = ${id}`.pipe(
        Effect.map((rows) => (rows[0] === undefined ? null : rowOf(rows[0]))),
      ),
    latestAdded: (threadId: ThreadId) =>
      sql<Record>`
        SELECT * FROM home_operations
        WHERE thread_id = ${threadId} AND state = 'added' AND kind <> 'fit'
        ORDER BY created_at DESC, rowid DESC LIMIT 1
      `.pipe(Effect.map((rows) => (rows[0] === undefined ? null : rowOf(rows[0])))),
    latest: (threadId: ThreadId) =>
      sql<Record>`
        SELECT * FROM home_operations
        WHERE thread_id = ${threadId} AND kind <> 'fit'
        ORDER BY created_at DESC, rowid DESC LIMIT 1
      `.pipe(Effect.map((rows) => (rows[0] === undefined ? null : rowOf(rows[0])))),
    /** Results that came into a folder while a turn ran there. */
    addedDuring: (from: string, through: string) =>
      sql<Record & { readonly title: string }>`
        SELECT o.*, json_extract(t.payload_json, '$.title') AS title FROM home_operations AS o
        JOIN orchestration_v2_projection_threads AS t ON t.thread_id = o.thread_id
        WHERE o.state IN ('added', 'undone') AND o.kind <> 'fit'
          AND o.created_at BETWEEN ${from} AND ${through}
        LIMIT 100
      `.pipe(Effect.map((rows) => rows.map((row) => ({ ...rowOf(row), title: row.title })))),
    copy: (threadId: ThreadId) =>
      sql<{
        readonly worktree_path: string;
        readonly start_tree: string;
        readonly base_tree: string;
        readonly fit_json: string | null;
      }>`SELECT * FROM home_copies WHERE thread_id = ${threadId}`.pipe(
        Effect.map(([row]): HomeCopy | null =>
          row === undefined
            ? null
            : {
                threadId,
                worktreePath: row.worktree_path,
                start: row.start_tree,
                base: row.base_tree,
                fit: row.fit_json === null ? null : decodePaths(row.fit_json),
              },
        ),
      ),
    saveCopy: (copy: HomeCopy) =>
      sql`
        INSERT INTO home_copies (thread_id, worktree_path, start_tree, base_tree, fit_json)
        VALUES (${copy.threadId}, ${copy.worktreePath}, ${copy.start}, ${copy.base},
          ${copy.fit === null ? null : encodePaths(copy.fit)})
        ON CONFLICT (thread_id) DO UPDATE SET worktree_path = excluded.worktree_path,
          start_tree = excluded.start_tree, base_tree = excluded.base_tree,
          fit_json = excluded.fit_json
      `.pipe(Effect.asVoid),
    /** What each own copy holds that came from the project. */
    bases: sql<{ readonly worktree_path: string; readonly base_tree: string }>`
      SELECT worktree_path, base_tree FROM home_copies
    `.pipe(
      Effect.map((rows) =>
        rows.map((row) => ({ worktreePath: row.worktree_path, base: row.base_tree })),
      ),
    ),
    /** Own copies whose result was added or undone, with no turn there since. */
    settledPlaces: sql<{ readonly path: string }>`
      SELECT DISTINCT json_extract(thread.payload_json, '$.worktreePath') AS path
      FROM home_operations AS operation
      JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = operation.thread_id
      WHERE operation.kind <> 'fit' AND operation.state IN ('added', 'undone')
        AND json_extract(thread.payload_json, '$.worktreePath') IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM orchestration_v2_projection_threads AS peer
          JOIN orchestration_v2_projection_runs AS run ON run.thread_id = peer.thread_id
          WHERE json_extract(peer.payload_json, '$.worktreePath') =
              json_extract(thread.payload_json, '$.worktreePath')
            AND (run.requested_at > operation.created_at
              OR run.status IN ('preparing', 'starting', 'running', 'waiting'))
        )
    `.pipe(Effect.map((rows) => rows.map(({ path }) => path))),
    forgetCopy: (threadId: ThreadId) =>
      sql`DELETE FROM home_copies WHERE thread_id = ${threadId}`.pipe(Effect.asVoid),
    workingIn: (projectId: ProjectId) =>
      sql<{ readonly count: number | bigint }>`
        SELECT COUNT(DISTINCT run.thread_id) AS count
        FROM orchestration_v2_projection_threads AS thread
        JOIN orchestration_v2_projection_runs AS run ON run.thread_id = thread.thread_id
        WHERE thread.project_id = ${projectId} AND thread.deleted_at IS NULL
          AND thread.archived_at IS NULL
          AND json_extract(thread.payload_json, '$.worktreePath') IS NULL
          AND json_extract(thread.payload_json, '$.lineage.relationshipToParent') IS NOT 'subagent'
          AND run.completed_at IS NULL AND run.status IN ('preparing', 'starting', 'running', 'waiting')
      `.pipe(Effect.map(([row]) => Number(row?.count ?? 0))),
    /** Every run that worked in the same folder while this chat's did (or `always`), its own included. */
    runsIn: (threadId: ThreadId, cwd: string, always = false) =>
      sql<{
        readonly thread_id: string;
        readonly title: string;
        readonly run_id: string;
        readonly started_at: string;
        readonly ended_at: string | null;
        readonly family: number | bigint;
        readonly scope_id: string;
        readonly ordinal: number | bigint;
      }>`
        WITH RECURSIVE family(thread_id) AS (
          SELECT ${threadId}
          UNION
          SELECT child.thread_id FROM family
          JOIN orchestration_v2_projection_threads AS child
            ON json_extract(child.payload_json, '$.lineage.parentThreadId') = family.thread_id
          WHERE json_extract(child.payload_json, '$.lineage.relationshipToParent') = 'subagent'
        ),
        runs AS MATERIALIZED (
          SELECT run.thread_id, run.run_id, run.requested_at AS started_at,
            run.completed_at AS ended_at, scope.scope_id,
            json_extract(run.payload_json, '$.ordinal') AS ordinal,
            run.thread_id IN (SELECT thread_id FROM family) AS family
          FROM orchestration_v2_projection_checkpoint_scopes AS scope
          JOIN orchestration_v2_projection_runs AS run ON run.thread_id = scope.thread_id
          JOIN orchestration_v2_projection_nodes AS node
            ON node.node_id = json_extract(run.payload_json, '$.rootNodeId')
            AND json_extract(node.payload_json, '$.checkpointScopeId') = scope.scope_id
          WHERE scope.kind = 'root_run'
            AND rtrim(json_extract(scope.payload_json, '$.cwd'), '/') = rtrim(${cwd}, '/')
            AND run.status NOT IN ('queued', 'rolled_back')
        )
        SELECT runs.*, json_extract(thread.payload_json, '$.title') AS title FROM runs
        JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = runs.thread_id
        WHERE runs.family OR ${always ? 1 : 0} OR EXISTS (
          SELECT 1 FROM runs AS own WHERE own.family
            AND own.started_at <= COALESCE(runs.ended_at, '9999')
            AND COALESCE(own.ended_at, '9999') >= runs.started_at
        )
        ORDER BY runs.started_at, runs.run_id
      `.pipe(
        Effect.map((rows) =>
          rows.map((row): PeerRun => ({
            threadId: ThreadId.make(row.thread_id),
            title: row.title,
            runId: row.run_id,
            startedAt: row.started_at,
            endedAt: row.ended_at,
            family: Number(row.family) === 1,
            scopeId: row.scope_id,
            ordinal: Number(row.ordinal),
          })),
        ),
      ),
    /** The files a run's tools say they edited, and whether it could have changed others. */
    editsOf: (runId: string) =>
      sql<{ readonly type: string; readonly payload_json: string }>`
        SELECT type, CASE WHEN type = 'file_change'
          THEN json_object('fileName', json_extract(payload_json, '$.fileName'),
            'changes', json_extract(payload_json, '$.changes')) ELSE '{}' END AS payload_json
        FROM orchestration_v2_projection_turn_items
        WHERE run_id = ${runId}
          AND type IN ('file_change', 'command_execution', 'dynamic_tool', 'subagent')
          AND json_extract(payload_json, '$.toolNonExecutionKind') IS NULL
      `.pipe(
        Effect.map((rows) => {
          const paths = new Set<string>();
          let commands = false;
          for (const row of rows) {
            if (row.type !== "file_change") {
              commands = true;
              continue;
            }
            const item = decodeEdit(row.payload_json);
            if (item.fileName) paths.add(item.fileName);
            for (const change of item.changes ?? []) {
              paths.add(change.path);
              if (change.oldPath) paths.add(change.oldPath);
            }
          }
          return { paths, commands };
        }),
      ),
  };
});
export type HomeStore = Effect.Success<typeof makeHomeStore>;

const decodeEdit = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      fileName: Schema.NullOr(Schema.String),
      changes: Schema.NullOr(
        Schema.Array(
          Schema.Struct({ path: Schema.String, oldPath: Schema.optional(Schema.String) }),
        ),
      ),
    }),
  ),
);
