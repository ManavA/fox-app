import { ThreadId, type ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import { BotWhen } from "@t3tools/contracts/bots";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { ByBots } from "./BotChats.ts";

const decodeWhen = Schema.decodeUnknownEffect(Schema.fromJsonString(BotWhen));

/** The chat `p` is a worker's, and the chat it works for. Written like the index on it. */
export const isWorker = (sql: SqlClient.SqlClient) =>
  sql`json_extract(p.payload_json, '$.lineage.relationshipToParent') = 'subagent'`;
export const hasRoot = (sql: SqlClient.SqlClient) =>
  sql`CASE WHEN json_valid(p.payload_json) THEN json_extract(p.payload_json, '$.lineage.rootThreadId') END`;
/** The run `r` works or will. One that is held in the queue waits for the person alone. */
export const isOpen = (sql: SqlClient.SqlClient) =>
  sql`(r.status IN ('preparing', 'starting', 'running', 'waiting')
    OR (r.status = 'queued' AND json_extract(r.payload_json, '$.queueHeld') IS NOT 1))`;

export const ROUTINE_ON_BOT_PAGE =
  "This routine belongs to a Bot. Only its person changes or starts it, on the Bot's page.";

export interface BotOfTask {
  readonly botId: string;
  readonly when: BotWhen;
  readonly paused: boolean;
  readonly runsPerDay: number;
}

/** Every run of a routine counts, also those of a routine that is gone by now. */
export const runsSince = Effect.fn("bots.runsSince")(function* (botId: string, since: string) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly message_id: string }>`
    SELECT m.message_id FROM orchestration_v2_projection_messages AS m
    JOIN bot_chats AS c ON c.thread_id = m.thread_id
    WHERE c.bot_id = ${botId} AND c.task_id IS NOT NULL AND m.created_at >= ${since}
      AND json_extract(m.payload_json, '$.scheduledTaskId') IS NOT NULL
  `;
  return rows.map((row) => row.message_id);
});

export const startOfDay = (now: DateTime.Zoned) =>
  DateTime.formatIso(DateTime.toUtc(DateTime.startOf(now, "day")));

/** What the schedule service asks about tasks that are a Bot's routines. */
export const makeBotRuns = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const runsOf = (botId: string, since: string) =>
    Effect.provideService(runsSince(botId, since), SqlClient.SqlClient, sql);
  /** The message of each run that starts now, in order, with its Bot. */
  const reserved = new Map<string, string>();
  return {
    of: Effect.fn("bots.ofTask")(function* (taskId: ScheduledTaskId) {
      const [row] = yield* sql<{
        readonly bot_id: string;
        readonly bot_when_json: string;
        readonly state: string;
        readonly runs_per_day: number;
      }>`
        SELECT t.bot_id, t.bot_when_json, b.state, b.runs_per_day
        FROM scheduled_tasks AS t JOIN bots AS b ON b.bot_id = t.bot_id
        WHERE t.task_id = ${taskId}
      `;
      return row === undefined
        ? null
        : ({
            botId: row.bot_id,
            when: yield* decodeWhen(row.bot_when_json),
            paused: row.state !== "on",
            runsPerDay: row.runs_per_day,
          } satisfies BotOfTask);
    }),
    /** Nothing but the Bots service changes or starts a routine. */
    isClosed: Effect.fn("bots.isClosed")(function* (taskId: ScheduledTaskId) {
      if (yield* ByBots) return false;
      const rows = yield* sql`
        SELECT 1 FROM scheduled_tasks WHERE task_id = ${taskId} AND bot_id IS NOT NULL
      `;
      return rows.length > 0;
    }),
    isBusy: (threadId: string) =>
      Effect.map(
        sql`
          SELECT 1 FROM orchestration_v2_projection_runs AS r
          WHERE ${isOpen(sql)} AND r.thread_id IN (
            SELECT ${threadId} UNION ALL
            SELECT p.thread_id FROM orchestration_v2_projection_threads AS p
            WHERE ${hasRoot(sql)} = ${threadId} AND ${isWorker(sql)}
          ) LIMIT 1
        `,
        (rows) => rows.length > 0,
      ),
    /**
     * Counts the run from now on, before its message is stored, so that runs which start together
     * share the day. True when the day has no run left for it.
     */
    reserve: Effect.fn("bots.reserve")(function* (
      bot: BotOfTask,
      messageId: string,
      now: DateTime.Zoned,
    ) {
      reserved.set(messageId, bot.botId);
      const earlier = [...reserved]
        .slice(0, [...reserved.keys()].indexOf(messageId))
        .flatMap(([id, botId]) => (botId === bot.botId ? [id] : []));
      const stored = yield* runsOf(bot.botId, startOfDay(now));
      return new Set([...earlier, ...stored]).size >= bot.runsPerDay;
    }),
    release: (messageId: string) => Effect.sync(() => void reserved.delete(messageId)),
    /** Before the chat exists, so its first answer already has the Bot's role and permission. */
    nameChat: Effect.fn("bots.nameChat")(function* (
      bot: BotOfTask,
      taskId: ScheduledTaskId,
      uuid: string,
    ) {
      const threadId = ThreadId.make(`thread:bot:${uuid}`);
      yield* sql`
        INSERT INTO bot_chats (thread_id, bot_id, task_id)
        VALUES (${threadId}, ${bot.botId}, ${taskId})
      `;
      return threadId;
    }),
  };
});
