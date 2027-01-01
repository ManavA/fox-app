import { ThreadId, type ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import type { ScheduledTaskHistoryEntry } from "@t3tools/contracts/scheduledTask";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

const HISTORY_RETENTION = 100;
/** Lines that say the same thing again only count up. */
const JOINED_KINDS: ReadonlySet<string> = new Set([
  "nothing_to_do",
  "check_failed",
  "bot_paused",
  "bot_busy",
  "bot_limit",
]);

export const addHistoryEntry = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  entry: {
    readonly taskId: ScheduledTaskId;
    readonly kind:
      | "started"
      | "start_failed"
      | "nothing_to_do"
      | "check_failed"
      | "ran_late"
      | "missed"
      | "bot_paused"
      | "bot_busy"
      | "bot_limit";
    readonly at: string;
    readonly lastAt?: string;
    readonly count?: number;
    readonly threadId?: ThreadId | null;
    readonly detail?: string | null;
  },
) {
  const { taskId, kind, at, lastAt = at, count = 1, threadId = null, detail = null } = entry;
  if (JOINED_KINDS.has(kind)) {
    const joined = yield* sql`
      UPDATE scheduled_task_history SET last_at = ${lastAt}, count = count + ${count}
      WHERE entry_id = (SELECT MAX(entry_id) FROM scheduled_task_history WHERE task_id = ${taskId})
        AND kind = ${kind} AND detail IS ${detail}
      RETURNING entry_id
    `;
    if (joined.length > 0) return;
  }
  yield* sql`
    INSERT INTO scheduled_task_history (task_id, kind, first_at, last_at, count, thread_id, detail)
    SELECT ${taskId}, ${kind}, ${at}, ${lastAt}, ${count}, ${threadId}, ${detail}
    WHERE EXISTS (SELECT 1 FROM scheduled_tasks WHERE task_id = ${taskId})
  `;
  yield* sql`
    DELETE FROM scheduled_task_history WHERE task_id = ${taskId} AND entry_id <= (
      SELECT entry_id FROM scheduled_task_history WHERE task_id = ${taskId}
      ORDER BY entry_id DESC LIMIT 1 OFFSET ${HISTORY_RETENTION}
    )
  `;
});

export const listHistoryEntries = (sql: SqlClient.SqlClient, taskId: ScheduledTaskId) =>
  sql<{
    readonly entry_id: number;
    readonly kind: string;
    readonly first_at: string;
    readonly last_at: string;
    readonly count: number;
    readonly thread_id: string | null;
    readonly detail: string | null;
  }>`
    SELECT * FROM scheduled_task_history WHERE task_id = ${taskId} ORDER BY entry_id DESC
  `.pipe(
    Effect.map((rows) =>
      rows.map((row): ScheduledTaskHistoryEntry => ({
        id: row.entry_id,
        kind: row.kind,
        at: row.first_at,
        lastAt: row.last_at,
        count: row.count,
        threadId: row.thread_id === null ? null : ThreadId.make(row.thread_id),
        detail: row.detail,
      })),
    ),
  );
