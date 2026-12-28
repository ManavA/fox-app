import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TEMP TABLE returned_terminal_positions AS
    WITH returned AS (
      SELECT item.thread_id, item.turn_item_id, item.ordinal, COALESCE((
        SELECT run.ordinal * 1000000
        FROM orchestration_v2_projection_runs AS run
        WHERE run.thread_id = item.thread_id AND run.requested_at <= item.updated_at
          AND run.status <> 'queued'
        ORDER BY run.ordinal DESC LIMIT 1
      ), 0) AS base
      FROM orchestration_v2_projection_turn_items AS item
      WHERE item.run_id IS NULL AND item.ordinal < 1000000
        AND (item.turn_item_id GLOB 'native-return:*'
          OR item.turn_item_id GLOB 'returned-from-terminal:*')
    ),
    ranges AS (
      SELECT thread_id, base, COALESCE((
        SELECT MAX(position.ordinal) FROM orchestration_v2_turn_item_positions AS position
        WHERE position.thread_id = returned.thread_id
          AND position.ordinal BETWEEN returned.base AND returned.base + 999999
      ), base) AS last
      FROM returned WHERE base > 0 GROUP BY thread_id, base
    )
    SELECT returned.thread_id, returned.turn_item_id,
      ranges.last + ROW_NUMBER() OVER (
        PARTITION BY returned.thread_id, returned.base ORDER BY returned.ordinal
      ) AS ordinal
    FROM returned JOIN ranges USING (thread_id, base)
  `;
  yield* sql`
    UPDATE orchestration_v2_turn_item_positions AS position SET ordinal = returned.ordinal
    FROM returned_terminal_positions AS returned
    WHERE position.thread_id = returned.thread_id AND position.turn_item_id = returned.turn_item_id
  `;
  yield* sql`
    UPDATE orchestration_v2_projection_turn_items AS item
    SET ordinal = returned.ordinal, payload_json = json_set(item.payload_json, '$.ordinal', returned.ordinal)
    FROM returned_terminal_positions AS returned
    WHERE item.turn_item_id = returned.turn_item_id
  `;
  yield* sql`
    UPDATE orchestration_events AS event
    SET payload_json = json_set(event.payload_json, '$.ordinal', returned.ordinal)
    FROM returned_terminal_positions AS returned
    WHERE event.event_id = CASE
      WHEN returned.turn_item_id GLOB 'returned-from-terminal:*'
        THEN substr(returned.turn_item_id, length('returned-from-terminal:') + 1)
      ELSE returned.turn_item_id
    END AND event.event_type = 'turn-item.updated'
  `;
  // Clients that saw the old order need a new snapshot when they reconnect.
  yield* sql`
    DELETE FROM orchestration_v2_projection_metadata
    WHERE projection_name GLOB 'event-log-run:*'
      AND EXISTS (SELECT 1 FROM returned_terminal_positions)
  `;
  yield* sql`DROP TABLE returned_terminal_positions`;
});
