import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS swarms (
      swarm_id TEXT PRIMARY KEY,
      lead_thread_id TEXT NOT NULL,
      title TEXT NOT NULL,
      created_at TEXT NOT NULL,
      stopped_at TEXT
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS swarms_lead_idx ON swarms(lead_thread_id)`;
  yield* sql`
    CREATE TABLE IF NOT EXISTS swarm_workers (
      position INTEGER PRIMARY KEY AUTOINCREMENT,
      worker_id TEXT NOT NULL UNIQUE,
      swarm_id TEXT NOT NULL REFERENCES swarms(swarm_id),
      parent_thread_id TEXT NOT NULL,
      depth INTEGER NOT NULL,
      environment_id TEXT NOT NULL,
      task_json TEXT NOT NULL,
      state TEXT NOT NULL,
      reason TEXT,
      told INTEGER NOT NULL DEFAULT 0,
      thread_id TEXT,
      task_id TEXT,
      created_at TEXT NOT NULL,
      started_at TEXT,
      ended_at TEXT
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS swarm_workers_swarm_idx ON swarm_workers(swarm_id, position)`;
  yield* sql`CREATE INDEX IF NOT EXISTS swarm_workers_parent_idx ON swarm_workers(parent_thread_id)`;
  yield* sql`CREATE INDEX IF NOT EXISTS swarm_workers_thread_idx ON swarm_workers(thread_id)`;
  yield* sql`
    CREATE INDEX IF NOT EXISTS swarm_workers_open_idx ON swarm_workers(state, position)
    WHERE state IN ('queued', 'starting', 'running')
  `;
});
