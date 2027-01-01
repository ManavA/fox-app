import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE commander_runs (
      position INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id TEXT NOT NULL UNIQUE,
      plan_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      kind TEXT NOT NULL,
      approval_id INTEGER NOT NULL,
      from_commit TEXT NOT NULL,
      to_commit TEXT NOT NULL,
      state TEXT NOT NULL,
      workflow_run_id TEXT,
      failure TEXT,
      created_at TEXT NOT NULL,
      ended_at TEXT
    )
  `;
  yield* sql`CREATE INDEX commander_runs_plan ON commander_runs (plan_id, position)`;
  yield* sql`CREATE UNIQUE INDEX commander_runs_one_open ON commander_runs (plan_id) WHERE state <> 'ended'`;
  yield* sql`
    CREATE TABLE commander_cancels (workflow_run_id TEXT PRIMARY KEY, reason TEXT NOT NULL)
    WITHOUT ROWID
  `;
  yield* sql`
    CREATE TABLE commander_results (
      run_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      position INTEGER NOT NULL,
      result_json TEXT NOT NULL,
      PRIMARY KEY (run_id, project_id)
    ) WITHOUT ROWID
  `;
});
