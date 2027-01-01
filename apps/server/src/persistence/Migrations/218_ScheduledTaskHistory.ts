import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN when_asleep TEXT`;
  yield* sql`
    CREATE TABLE scheduled_task_history (
      entry_id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      first_at TEXT NOT NULL,
      last_at TEXT NOT NULL,
      count INTEGER NOT NULL,
      thread_id TEXT,
      detail TEXT
    )
  `;
  yield* sql`
    CREATE INDEX idx_scheduled_task_history_task ON scheduled_task_history (task_id, entry_id)
  `;
  yield* sql`
    CREATE TRIGGER scheduled_task_history_delete AFTER DELETE ON scheduled_tasks
    BEGIN DELETE FROM scheduled_task_history WHERE task_id = OLD.task_id; END
  `;
});
