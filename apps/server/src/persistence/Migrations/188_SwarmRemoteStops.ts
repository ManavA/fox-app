import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE swarm_workers ADD COLUMN pending_stop INTEGER NOT NULL DEFAULT 0`;
  yield* sql`ALTER TABLE swarm_workers ADD COLUMN returned_branch TEXT`;
  yield* sql`ALTER TABLE swarm_workers ADD COLUMN result_checked INTEGER NOT NULL DEFAULT 0`;
  yield* sql`
    CREATE TABLE swarm_cancelled_launches (
      thread_id TEXT PRIMARY KEY
    )
  `;
});
