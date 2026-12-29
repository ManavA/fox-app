import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Whatever a paired computer's session lets in names that session, and ends with it.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE auth_sessions ADD COLUMN paired_session_id TEXT`;
  yield* sql`ALTER TABLE auth_pairing_links ADD COLUMN paired_session_id TEXT`;
  yield* sql`
    UPDATE auth_sessions SET paired_session_id = session_id
    WHERE session_id IN (SELECT session_id FROM paired_computers)
  `;
});
