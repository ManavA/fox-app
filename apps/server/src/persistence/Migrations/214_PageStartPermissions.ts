import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** The start command a person allowed for a project. Another command has to be allowed again. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE page_start_permissions (
      project_id TEXT PRIMARY KEY,
      command TEXT NOT NULL
    ) WITHOUT ROWID
  `;
});
