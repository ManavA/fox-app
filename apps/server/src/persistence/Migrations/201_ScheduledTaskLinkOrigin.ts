import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** The linked computer that saved a task last. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN link_origin_json TEXT`;
});
