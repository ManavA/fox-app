import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** Nothing recorded the access agents had in a folder until now, so folders from before are limited. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE agent_folder_access (
      folder TEXT PRIMARY KEY,
      limited INTEGER NOT NULL
    ) WITHOUT ROWID
  `;
  yield* sql`
    INSERT OR IGNORE INTO agent_folder_access (folder, limited)
    SELECT folder, 1 FROM (
      SELECT CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.worktreePath') END
        AS folder
      FROM orchestration_v2_projection_threads
      UNION
      SELECT CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.cwd') END
      FROM orchestration_v2_projection_checkpoint_scopes
      UNION
      SELECT CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.cwd') END
      FROM orchestration_v2_projection_provider_sessions
    ) WHERE folder IS NOT NULL
  `;
});
