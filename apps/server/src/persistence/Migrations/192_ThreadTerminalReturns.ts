import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE thread_terminal_returns (
      thread_id TEXT PRIMARY KEY NOT NULL,
      import_id TEXT UNIQUE NOT NULL,
      instance_id TEXT NOT NULL,
      source TEXT NOT NULL,
      native_id TEXT NOT NULL,
      cwd TEXT NOT NULL,
      since_ms INTEGER NOT NULL
    )
  `;
});
