import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE bot_chats (
      thread_id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL,
      task_id TEXT
    ) WITHOUT ROWID
  `;
  yield* sql`CREATE INDEX bot_chats_bot ON bot_chats (bot_id)`;
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN bot_id TEXT`;
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN bot_when_json TEXT`;
  yield* sql`
    CREATE INDEX idx_scheduled_tasks_bot ON scheduled_tasks (bot_id) WHERE bot_id IS NOT NULL
  `;

  // The chat that was the Commander by its name becomes the Commander by record. A Bot has Full
  // access only once the person chooses it on its page.
  const named = sql`
    FROM orchestration_v2_projection_threads
    WHERE title = 'Commander' AND archived_at IS NULL AND deleted_at IS NULL
      AND json_extract(payload_json, '$.pinnedAt') IS NOT NULL
    ORDER BY created_at, thread_id LIMIT 1
  `;
  yield* sql`
    INSERT INTO bots (
      bot_id, kind, name, icon, role, notes, model_json, runtime_mode, project_id,
      home_thread_id, runs_per_day, minutes_per_run, state, version, changed_by,
      created_at, updated_at
    )
    SELECT 'commander', 'commander', 'Commander', 'branch', '', '',
      json_extract(payload_json, '$.modelSelection'),
      CASE runtime_mode WHEN 'full-access' THEN 'approval-required' ELSE runtime_mode END,
      project_id,
      thread_id, 4, 30, 'on', 1, 'Fox', created_at, updated_at
    ${named}
  `;
  yield* sql`
    INSERT INTO bot_chats (thread_id, bot_id, task_id)
    SELECT home_thread_id, bot_id, NULL FROM bots
  `;
});
