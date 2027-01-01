import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** Which chats were shown a note of fox-db. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS fox_shown_notes (
      handle TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      shown_at TEXT NOT NULL,
      PRIMARY KEY (handle, thread_id)
    ) WITHOUT ROWID
  `;
});
