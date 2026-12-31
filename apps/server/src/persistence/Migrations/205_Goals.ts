import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE fox_goals (
      position INTEGER PRIMARY KEY AUTOINCREMENT,
      goal_id TEXT NOT NULL UNIQUE,
      thread_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      open INTEGER NOT NULL,
      dismissed INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      goal_json TEXT NOT NULL
    )
  `;
  yield* sql`CREATE UNIQUE INDEX fox_goals_one_open ON fox_goals (thread_id) WHERE open = 1`;
  yield* sql`CREATE INDEX fox_goals_thread ON fox_goals (thread_id, position)`;
});
