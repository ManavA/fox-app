import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE run_step_snapshots (
      thread_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      item_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      cwd TEXT NOT NULL,
      state TEXT NOT NULL,
      reason TEXT,
      ref TEXT,
      shared_with INTEGER NOT NULL DEFAULT 1,
      changed_files INTEGER NOT NULL DEFAULT 0,
      additions INTEGER NOT NULL DEFAULT 0,
      deletions INTEGER NOT NULL DEFAULT 0,
      new_bytes INTEGER NOT NULL DEFAULT 0,
      captured_at INTEGER NOT NULL,
      PRIMARY KEY (thread_id, run_id, item_id)
    ) WITHOUT ROWID
  `;
  yield* sql`CREATE INDEX run_step_snapshots_saved_idx ON run_step_snapshots(captured_at) WHERE ref IS NOT NULL`;
});
