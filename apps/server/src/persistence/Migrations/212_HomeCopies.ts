import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** What a chat's own copy started from, and up to where its result is in the project. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE home_copies (
      thread_id TEXT PRIMARY KEY,
      worktree_path TEXT NOT NULL,
      start_tree TEXT NOT NULL,
      base_tree TEXT NOT NULL,
      fit_json TEXT
    )
  `;
});
