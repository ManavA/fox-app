import { ThreadId, type ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import { BotWhen } from "@t3tools/contracts/bots";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { ByBots } from "./BotChats.ts";

const decodeWhen = Schema.decodeUnknownEffect(Schema.fromJsonString(BotWhen));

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
  const [row] = yield* sql<{ readonly runs: number }>`
    SELECT COUNT(*) AS runs FROM orchestration_v2_projection_messages AS m
    JOIN bot_chats AS c ON c.thread_id = m.thread_id
    WHERE c.bot_id = ${botId} AND c.task_id IS NOT NULL AND m.created_at >= ${since}
      AND json_extract(m.payload_json, '$.scheduledTaskId') IS NOT NULL
  `;
  return row?.runs ?? 0;
});

export const startOfDay = (now: DateTime.Zoned) =>
  DateTime.formatIso(DateTime.toUtc(DateTime.startOf(now, "day")));

/** What the schedule service asks about tasks that are a Bot's routines. */
export const makeBotRuns = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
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
          SELECT 1 FROM orchestration_v2_projection_runs WHERE thread_id = ${threadId}
            AND status IN ('queued', 'preparing', 'starting', 'running', 'waiting') LIMIT 1
        `,
        (rows) => rows.length > 0,
      ),
    isSpent: (bot: BotOfTask, now: DateTime.Zoned) =>
      Effect.map(
        Effect.provideService(runsSince(bot.botId, startOfDay(now)), SqlClient.SqlClient, sql),
        (runs) => runs >= bot.runsPerDay,
      ),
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
