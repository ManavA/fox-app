import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE page_changes (
      run_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      result_json TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX page_changes_thread ON page_changes (thread_id, created_at)`;
});
