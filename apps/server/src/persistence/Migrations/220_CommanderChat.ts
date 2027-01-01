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
});
