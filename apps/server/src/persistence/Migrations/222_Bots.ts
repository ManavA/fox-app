import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE bots (
      bot_id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      icon TEXT NOT NULL,
      role TEXT NOT NULL,
      notes TEXT NOT NULL,
      model_json TEXT NOT NULL,
      runtime_mode TEXT NOT NULL,
      project_id TEXT NOT NULL,
      home_thread_id TEXT NOT NULL,
      runs_per_day INTEGER NOT NULL,
      minutes_per_run INTEGER NOT NULL,
      state TEXT NOT NULL,
      version INTEGER NOT NULL,
      changed_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) WITHOUT ROWID
  `;
  yield* sql`
    CREATE UNIQUE INDEX bots_one_commander ON bots (kind)
    WHERE kind = 'commander' AND state <> 'deleted'
  `;
  yield* sql`
    CREATE TABLE bot_notes (
      note_id INTEGER PRIMARY KEY AUTOINCREMENT,
      bot_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      line TEXT NOT NULL,
      text TEXT NOT NULL,
      written_at TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX bot_notes_bot ON bot_notes (bot_id, note_id)`;
});
