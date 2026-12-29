import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** Paired computers could read these webhook addresses until now, so the next one to go ends them. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN webhook_seen INTEGER NOT NULL DEFAULT 0`;
  yield* sql`
    UPDATE scheduled_tasks SET webhook_seen = 1
    WHERE webhook_token IS NOT NULL AND EXISTS (SELECT 1 FROM paired_computers)
  `;
});
