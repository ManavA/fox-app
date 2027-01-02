import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE commander_chat (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      thread_id TEXT NOT NULL
    )
  `;
  const bots = yield* sql`SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'bots'`;
  if (bots.length > 0) {
    yield* sql`
      INSERT INTO commander_chat (singleton, thread_id)
      SELECT 1, home_thread_id FROM bots WHERE kind = 'commander' AND state <> 'deleted'
    `;
  }
});
