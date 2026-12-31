import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE review_part_marks (
      root TEXT NOT NULL,
      part_id TEXT NOT NULL,
      looked_at TEXT NOT NULL,
      PRIMARY KEY (root, part_id)
    ) WITHOUT ROWID
  `;
});
