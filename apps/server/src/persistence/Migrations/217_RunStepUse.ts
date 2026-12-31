import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE run_step_use (
      action TEXT NOT NULL,
      day TEXT NOT NULL,
      uses INTEGER NOT NULL,
      PRIMARY KEY (action, day)
    ) WITHOUT ROWID
  `;
});
