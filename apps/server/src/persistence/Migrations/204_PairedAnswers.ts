import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** Off for the pairs from before: nobody was told of this right when they made them. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE paired_computers ADD COLUMN answers_work INTEGER NOT NULL DEFAULT 0`;
});
