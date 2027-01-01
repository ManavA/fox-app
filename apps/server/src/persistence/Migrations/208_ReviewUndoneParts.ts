import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE review_undone_parts (
      undo_id TEXT PRIMARY KEY,
      root TEXT NOT NULL,
      undone_at TEXT NOT NULL,
      edit_json TEXT NOT NULL
    ) WITHOUT ROWID
  `;
  yield* sql`CREATE INDEX review_undone_parts_root_idx ON review_undone_parts(root, undone_at)`;
});
