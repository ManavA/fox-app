import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// The other computer's key is its whole identity: a connection that shows another one is refused.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE paired_computers (
      environment_id TEXT PRIMARY KEY,
      key_fingerprint TEXT NOT NULL UNIQUE,
      key_hash TEXT NOT NULL,
      session_id TEXT,
      their_session TEXT,
      sends_work INTEGER NOT NULL DEFAULT 0,
      paired_as TEXT NOT NULL,
      label TEXT NOT NULL,
      os TEXT NOT NULL,
      version TEXT NOT NULL,
      addresses_json TEXT NOT NULL,
      access TEXT NOT NULL,
      their_access TEXT NOT NULL,
      paired_at TEXT NOT NULL,
      last_seen_at TEXT
    )
  `;
});
