import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE home_operations (
      operation_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      state TEXT NOT NULL,
      base TEXT NOT NULL,
      result TEXT NOT NULL,
      files INTEGER NOT NULL,
      operation_json TEXT NOT NULL,
      undo_json TEXT,
      hooks_json TEXT,
      created_at TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX home_operations_thread ON home_operations (thread_id, created_at)`;
  yield* sql`
    CREATE INDEX home_operations_open ON home_operations (state)
    WHERE state IN ('adding', 'undoing')
  `;
});
