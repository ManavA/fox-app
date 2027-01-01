import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** Plans across projects. A person's yes is kept apart from them, and from workflow questions. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE commander_plans (
      position INTEGER PRIMARY KEY AUTOINCREMENT,
      plan_id TEXT NOT NULL UNIQUE,
      thread_id TEXT,
      state TEXT NOT NULL,
      version INTEGER NOT NULL,
      approval_id INTEGER,
      seen_commit TEXT,
      start_position INTEGER NOT NULL DEFAULT 0,
      look_json TEXT,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX commander_plans_thread ON commander_plans (thread_id)`;
  yield* sql`
    CREATE TABLE commander_plan_versions (
      plan_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      body_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (plan_id, version)
    ) WITHOUT ROWID
  `;
  yield* sql`
    CREATE TABLE commander_approvals (
      approval_id INTEGER PRIMARY KEY AUTOINCREMENT,
      plan_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      kind TEXT NOT NULL,
      session_id TEXT NOT NULL,
      label TEXT NOT NULL,
      given_at TEXT NOT NULL
    )
  `;
  // Apps of unknown origin that the person allowed in the Fox window.
  yield* sql`
    CREATE TABLE commander_approvers (
      session_id TEXT PRIMARY KEY,
      proof_key TEXT,
      label TEXT NOT NULL,
      allowed_at TEXT NOT NULL
    ) WITHOUT ROWID
  `;
});
