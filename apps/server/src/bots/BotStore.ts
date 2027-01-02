import { ProjectId, ScheduledTaskId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  BotIcon,
  type BotNote,
  type BotProfile,
  type BotRoutine,
  type BotRoutineDraft,
  BotWhen,
} from "@t3tools/contracts/bots";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { hasRoot, isOpen, isWorker } from "./botRuns.ts";
import { saysNothingNew } from "./nothingNew.ts";

const ModelJson = Schema.fromJsonString(Schema.toCodecJson(ModelSelection));
const encodeModel = Schema.encodeSync(ModelJson);
const decodeModel = Schema.decodeSync(ModelJson);
const WhenJson = Schema.fromJsonString(BotWhen);
const encodeWhen = Schema.encodeSync(WhenJson);
const decodeWhen = Schema.decodeSync(WhenJson);
const decodeIcon = Schema.decodeUnknownSync(BotIcon);

const NOTES_SHOWN = 20;
const FAILED: ReadonlySet<string> = new Set(["start_failed", "check_failed"]);

interface BotRow {
  readonly bot_id: string;
  readonly kind: "commander" | "own";
  readonly name: string;
  readonly icon: string;
  readonly role: string;
  readonly notes: string;
  readonly model_json: string;
  readonly runtime_mode: RuntimeMode;
  readonly project_id: string;
  readonly home_thread_id: string;
  readonly runs_per_day: number;
  readonly minutes_per_run: number;
  readonly state: "on" | "paused";
  readonly version: number;
}

export interface BotRecord extends BotProfile {
  readonly botId: string;
  readonly kind: "commander" | "own";
  readonly notes: string;
  readonly homeThreadId: ThreadId;
  readonly state: "on" | "paused";
  readonly version: number;
}

const toRecord = (row: BotRow): BotRecord => ({
  botId: row.bot_id,
  kind: row.kind,
  name: row.name,
  icon: decodeIcon(row.icon),
  role: row.role,
  notes: row.notes,
  agent: decodeModel(row.model_json),
  mode: row.runtime_mode,
  projectId: ProjectId.make(row.project_id),
  homeThreadId: ThreadId.make(row.home_thread_id),
  runsPerDay: Number(row.runs_per_day),
  minutesPerRun: Number(row.minutes_per_run),
  state: row.state,
  version: Number(row.version),
});

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const changed = yield* PubSub.sliding<void>(1);
  const announce = PubSub.publish(changed, undefined);
  const now = Effect.map(DateTime.now, DateTime.formatIso);

  /** Each chat of a Bot, and beside it the chats of its workers. */
  const family = sql`(
    SELECT thread_id AS chat_id, thread_id FROM bot_chats
    UNION ALL
    SELECT h.thread_id AS chat_id, p.thread_id FROM bot_chats AS h
    JOIN orchestration_v2_projection_threads AS p ON ${hasRoot(sql)} = h.thread_id
    WHERE ${isWorker(sql)}
  )`;

  const list = sql<BotRow>`
    SELECT b.* FROM bots AS b WHERE b.state <> 'deleted'
    ORDER BY b.kind = 'commander' DESC, b.created_at, b.bot_id
  `.pipe(
    Effect.orDie,
    Effect.map((rows) => rows.map(toRecord)),
  );
  const get = (botId: string) =>
    Effect.map(list, (bots) => bots.find((bot) => bot.botId === botId) ?? null);

  return {
    changed,
    announce,
    list,
    get,
    add: Effect.fn("BotStore.add")(function* (
      bot: Omit<BotRecord, "state" | "version" | "notes">,
      by: string,
    ) {
      const at = yield* now;
      yield* sql
        .withTransaction(
          Effect.gen(function* () {
            // A deleted Commander leaves its row. The next one takes its place.
            yield* sql`DELETE FROM bots WHERE bot_id = ${bot.botId} AND state = 'deleted'`;
            yield* sql`
              INSERT INTO bots (
                bot_id, kind, name, icon, role, notes, model_json, runtime_mode, project_id,
                home_thread_id, runs_per_day, minutes_per_run, state, version, changed_by,
                created_at, updated_at
              ) VALUES (
                ${bot.botId}, ${bot.kind}, ${bot.name}, ${bot.icon}, ${bot.role}, '',
                ${encodeModel(bot.agent)}, ${bot.mode}, ${bot.projectId}, ${bot.homeThreadId},
                ${bot.runsPerDay}, ${bot.minutesPerRun}, 'on', 1, ${by}, ${at}, ${at}
              )
            `;
            yield* sql`
              INSERT INTO bot_chats (thread_id, bot_id, task_id)
              VALUES (${bot.homeThreadId}, ${bot.botId}, NULL)
              ON CONFLICT (thread_id) DO UPDATE SET bot_id = excluded.bot_id, task_id = NULL
            `;
          }),
        )
        .pipe(Effect.orDie);
      yield* announce;
    }),
    /** The notes as they are now become what `notesOf` makes of them. Null from it writes nothing. */
    change: Effect.fn("BotStore.change")(function* (
      botId: string,
      version: number,
      profile: BotProfile,
      notesOf: (now: string) => string | null,
      by: string,
    ) {
      const changed = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const bot = yield* get(botId);
            if (bot?.version !== version) return "other-version" as const;
            const notes = notesOf(bot.notes);
            if (notes === null) return "no-room" as const;
            yield* sql`
              UPDATE bots SET name = ${profile.name}, icon = ${profile.icon}, role = ${profile.role},
                notes = ${notes}, model_json = ${encodeModel(profile.agent)},
                runtime_mode = ${profile.mode}, runs_per_day = ${profile.runsPerDay},
                minutes_per_run = ${profile.minutesPerRun}, version = version + 1,
                changed_by = ${by}, updated_at = ${yield* now}
              WHERE bot_id = ${botId}
            `;
            return "changed" as const;
          }),
        )
        .pipe(Effect.orDie);
      yield* announce;
      return changed;
    }),
    /** The former chat is an ordinary one from now on. */
    moveHome: Effect.fn("BotStore.moveHome")(function* (
      bot: BotRecord,
      to: Pick<BotRecord, "agent" | "mode" | "projectId" | "homeThreadId">,
      by: string,
    ) {
      yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* sql`
              UPDATE bots SET home_thread_id = ${to.homeThreadId}, project_id = ${to.projectId},
                model_json = ${encodeModel(to.agent)}, runtime_mode = ${to.mode},
                version = version + 1, changed_by = ${by}, updated_at = ${yield* now}
              WHERE bot_id = ${bot.botId}
            `;
            yield* sql`DELETE FROM bot_chats WHERE thread_id = ${bot.homeThreadId}`;
            yield* sql`
              INSERT INTO bot_chats (thread_id, bot_id, task_id)
              VALUES (${to.homeThreadId}, ${bot.botId}, NULL)
            `;
          }),
        )
        .pipe(Effect.orDie);
      yield* announce;
    }),
    /** Fox itself set Supervised here, and nobody saved the Bot's page since. */
    isForcedSupervised: Effect.fn("BotStore.isForcedSupervised")(function* (botId: string) {
      const rows = yield* sql`
        SELECT 1 FROM bots AS b
        JOIN orchestration_v2_projection_threads AS t ON t.thread_id = b.home_thread_id
        WHERE b.bot_id = ${botId} AND b.state <> 'deleted' AND b.version = 1
          AND b.runtime_mode = 'approval-required'
          AND (t.runtime_mode <> b.runtime_mode OR (
            SELECT r.command_id FROM orchestration_command_receipts AS r
            WHERE r.aggregate_id = b.home_thread_id AND r.command_type = 'thread.runtime-mode.set'
              AND r.status = 'accepted'
            ORDER BY r.result_sequence DESC LIMIT 1
          ) LIKE 'server:bot:%')
      `.pipe(Effect.orDie);
      return rows.length > 0;
    }),
    setMode: Effect.fn("BotStore.setMode")(function* (
      bot: BotRecord,
      mode: BotRecord["mode"],
      by: string,
    ) {
      yield* sql`
        UPDATE bots SET runtime_mode = ${mode}, version = version + 1, changed_by = ${by},
          updated_at = ${yield* now}
        WHERE bot_id = ${bot.botId} AND version = ${bot.version}
      `.pipe(Effect.orDie);
      yield* announce;
    }),
    setState: Effect.fn("BotStore.setState")(function* (botId: string, state: "on" | "paused") {
      yield* sql`
        UPDATE bots SET state = ${state}, updated_at = ${yield* now}
        WHERE bot_id = ${botId} AND state <> 'deleted'
      `.pipe(Effect.orDie);
      yield* announce;
    }),
    /** Its words go at once. The chats stay its own until they are in the archive. */
    markDeleted: Effect.fn("BotStore.markDeleted")(function* (botId: string) {
      yield* sql
        .withTransaction(
          Effect.andThen(
            sql`
              UPDATE bots SET state = 'deleted', role = '', notes = '', updated_at = ${yield* now}
              WHERE bot_id = ${botId}
            `,
            sql`DELETE FROM bot_notes WHERE bot_id = ${botId}`,
          ),
        )
        .pipe(Effect.orDie);
      yield* announce;
    }),
    /** Bots whose deletion is not through, and those whose project went with all its chats. */
    leftovers: Effect.fn("BotStore.leftovers")(function* () {
      const rows = yield* sql<{ readonly bot_id: string }>`
        SELECT b.bot_id FROM bots AS b
        WHERE (b.state = 'deleted' AND (
            EXISTS (SELECT 1 FROM scheduled_tasks AS t WHERE t.bot_id = b.bot_id)
            OR EXISTS (
              SELECT 1 FROM bot_chats AS c
              JOIN orchestration_v2_projection_threads AS p ON p.thread_id = c.thread_id
              WHERE c.bot_id = b.bot_id AND p.archived_at IS NULL AND p.deleted_at IS NULL
            )
          ))
          OR (b.state <> 'deleted' AND EXISTS (
            SELECT 1 FROM orchestration_v2_projection_threads AS p
            WHERE p.thread_id = b.home_thread_id AND p.deleted_at IS NOT NULL
          ))
      `.pipe(Effect.orDie);
      return rows.map((row) => row.bot_id);
    }),
    forgetChats: (botId: string) =>
      // A run that starts meanwhile names its chat before the chat is there. That one is next.
      sql`
        DELETE FROM bot_chats WHERE bot_id = ${botId} AND thread_id IN (
          SELECT thread_id FROM orchestration_v2_projection_threads
        )
      `.pipe(Effect.orDie, Effect.asVoid),
    /** The Bot's chats, with what goes on in them and in those of their workers. */
    chats: Effect.fn("BotStore.chats")(function* (botId: string) {
      const rows = yield* sql<{
        readonly thread_id: string;
        readonly runtime_mode: RuntimeMode;
        readonly model_json: string;
        readonly archived: number;
        readonly busy: number;
      }>`
        SELECT c.thread_id, p.runtime_mode, p.archived_at IS NOT NULL AS archived,
          json_extract(p.payload_json, '$.modelSelection') AS model_json,
          EXISTS (
            SELECT 1 FROM ${family} AS f
            JOIN orchestration_v2_projection_runs AS r ON r.thread_id = f.thread_id
            WHERE f.chat_id = c.thread_id AND ${isOpen(sql)}
          ) AS busy
        FROM bot_chats AS c
        JOIN orchestration_v2_projection_threads AS p ON p.thread_id = c.thread_id
        WHERE c.bot_id = ${botId} AND p.deleted_at IS NULL
      `.pipe(Effect.orDie);
      return rows.map((row) => ({
        threadId: ThreadId.make(row.thread_id),
        mode: row.runtime_mode,
        agent: decodeModel(row.model_json),
        archived: row.archived === 1,
        busy: row.busy === 1,
      }));
    }),
    /** The chats of the workers that the Bot started. */
    workers: Effect.fn("BotStore.workers")(function* (botId: string) {
      const rows = yield* sql<{
        readonly thread_id: string;
        readonly runtime_mode: RuntimeMode;
        readonly busy: number;
      }>`
        SELECT p.thread_id, p.runtime_mode, EXISTS (
          SELECT 1 FROM orchestration_v2_projection_runs AS r
          WHERE r.thread_id = p.thread_id AND ${isOpen(sql)}
        ) AS busy
        FROM bot_chats AS c
        JOIN orchestration_v2_projection_threads AS p ON ${hasRoot(sql)} = c.thread_id
        WHERE c.bot_id = ${botId} AND ${isWorker(sql)} AND p.deleted_at IS NULL
      `.pipe(Effect.orDie);
      return rows.map((row) => ({
        threadId: ThreadId.make(row.thread_id),
        mode: row.runtime_mode,
        busy: row.busy === 1,
      }));
    }),
    /** All chats of the last days, with those of the workers the Bot started. */
    allChatIds: Effect.fn("BotStore.allChatIds")(function* (botId: string) {
      const rows = yield* sql<{ readonly thread_id: string }>`
        SELECT thread_id FROM bot_chats WHERE bot_id = ${botId}
        UNION
        SELECT p.thread_id FROM orchestration_v2_projection_threads AS p
        JOIN bot_chats AS c ON c.thread_id = json_extract(p.payload_json, '$.lineage.rootThreadId')
        WHERE c.bot_id = ${botId}
          AND json_extract(p.payload_json, '$.lineage.relationshipToParent') = 'subagent'
      `.pipe(Effect.orDie);
      return rows.map((row) => row.thread_id);
    }),
    /** How long the routines worked. The time a run waits for its person does not count here. */
    minutesSince: Effect.fn("BotStore.minutesSince")(function* (botId: string, since: string) {
      const [row] = yield* sql<{ readonly minutes: number | null }>`
        SELECT SUM(julianday(r.completed_at) - julianday(r.requested_at)) * 1440 AS minutes
        FROM orchestration_v2_projection_runs AS r
        JOIN bot_chats AS c ON c.thread_id = r.thread_id
        WHERE c.bot_id = ${botId} AND r.completed_at IS NOT NULL AND r.requested_at >= ${since}
      `.pipe(Effect.orDie);
      return Math.round(row?.minutes ?? 0);
    }),
    /** A run that goes on after a restart is still the same one. */
    runsInChats: Effect.fn("BotStore.runsInChats")(function* (botId: string, since: string) {
      const [row] = yield* sql<{ readonly runs: number }>`
        SELECT COUNT(*) AS runs FROM orchestration_v2_projection_runs AS r
        JOIN bot_chats AS c ON c.thread_id = r.thread_id
        WHERE c.bot_id = ${botId} AND r.requested_at >= ${since}
          AND json_extract(r.payload_json, '$.restartContinuationOfRunId') IS NULL
      `.pipe(Effect.orDie);
      return Number(row?.runs ?? 0);
    }),
    /**
     * Routines at work, with all that works for them: the chat itself or a worker. What waits for
     * the person does not, nor does a chat whose worker waits. A report of a worker goes on with
     * the occurrence that started it.
     */
    working: sql<{
      readonly run_id: string;
      readonly chat_id: string;
      readonly minutes_per_run: number;
      readonly occurrence: string | null;
    }>`
      SELECT r.run_id, f.chat_id, b.minutes_per_run, (
        SELECT m.message_id FROM orchestration_v2_projection_messages AS m
        WHERE m.thread_id = f.chat_id AND (
          json_extract(m.payload_json, '$.scheduledTaskId') IS NOT NULL
          OR (json_extract(m.payload_json, '$.createdBy') = 'user'
            AND json_extract(m.payload_json, '$.role') = 'user'
            AND json_extract(m.payload_json, '$.notification') IS NULL
            AND json_extract(m.payload_json, '$.delegatedCompletion') IS NULL)
        ) ORDER BY m.created_at DESC, m.message_id DESC LIMIT 1
      ) AS occurrence
      FROM bot_chats AS c
      JOIN bots AS b ON b.bot_id = c.bot_id
      JOIN ${family} AS f ON f.chat_id = c.thread_id
      JOIN orchestration_v2_projection_runs AS r ON r.thread_id = f.thread_id
      WHERE c.task_id IS NOT NULL AND r.status IN ('preparing', 'starting', 'running', 'waiting')
        AND NOT EXISTS (
          SELECT 1 FROM orchestration_v2_projection_runtime_requests AS q
          JOIN ${family} AS w ON w.thread_id = q.thread_id
          WHERE w.chat_id = f.chat_id AND q.status = 'pending'
            AND (q.thread_id = f.thread_id OR f.thread_id = f.chat_id)
        )
    `.pipe(Effect.orDie),
    routines: Effect.fn("BotStore.routines")(function* (botId: string) {
      const rows = yield* sql<{
        readonly task_id: string;
        readonly title: string;
        readonly prompt: string;
        readonly enabled: number;
        readonly thread_id: string | null;
        readonly bot_when_json: string;
        readonly next_run_at: string | null;
        readonly last_run_at: string | null;
        readonly last_run_status: string;
        readonly last_run_error: string | null;
        readonly kind: string | null;
        readonly last_at: string | null;
        readonly detail: string | null;
        readonly last_said: string | null;
      }>`
        SELECT t.task_id, t.title, t.prompt, t.enabled, t.thread_id, t.bot_when_json,
          t.next_run_at, t.last_run_at, t.last_run_status, t.last_run_error,
          h.kind, h.last_at, h.detail, (
            SELECT json_extract(said.payload_json, '$.text')
            FROM orchestration_v2_projection_messages AS said
            JOIN orchestration_v2_projection_runs AS r ON r.run_id = said.run_id
            WHERE said.thread_id = t.thread_id AND said.role = 'assistant'
              AND r.status = 'completed' AND r.run_id = (
                SELECT run_id FROM orchestration_v2_projection_runs
                WHERE thread_id = t.thread_id ORDER BY ordinal DESC LIMIT 1
              )
            ORDER BY said.created_at DESC, said.message_id DESC LIMIT 1
          ) AS last_said
        FROM scheduled_tasks AS t
        LEFT JOIN scheduled_task_history AS h ON h.entry_id = (
          SELECT MAX(entry_id) FROM scheduled_task_history WHERE task_id = t.task_id
        )
        WHERE t.bot_id = ${botId} ORDER BY t.created_at, t.task_id
      `.pipe(Effect.orDie);
      return rows.map((row): BotRoutine => ({
        taskId: ScheduledTaskId.make(row.task_id),
        title: row.title,
        prompt: row.prompt,
        when: decodeWhen(row.bot_when_json),
        enabled: row.enabled === 1,
        threadId: row.thread_id === null ? null : ThreadId.make(row.thread_id),
        nextRunAt: row.next_run_at,
        lastRunAt: row.last_run_at,
        lastRunFailed:
          row.kind === null || row.kind === "started" || FAILED.has(row.kind)
            ? row.last_run_status === "failed"
            : false,
        foundNothing:
          row.kind === "started" && row.last_said !== null && saysNothingNew(row.last_said),
        last:
          row.kind === null || row.last_at === null
            ? null
            : {
                kind: row.kind,
                at: row.last_at,
                // How a started run ended stands on the task alone.
                detail: row.detail ?? (row.kind === "started" ? row.last_run_error : null),
              },
      }));
    }),
    /** Another event to wait for starts from what is there now. */
    bindRoutine: Effect.fn("BotStore.bindRoutine")(function* (
      botId: string,
      taskId: ScheduledTaskId,
      when: BotRoutineDraft["when"],
    ) {
      const json = encodeWhen(when);
      yield* sql`
        UPDATE scheduled_tasks SET bot_id = ${botId},
          gate_printed = CASE WHEN bot_when_json IS ${json} THEN gate_printed ELSE NULL END,
          bot_when_json = ${json}
        WHERE task_id = ${taskId}
      `.pipe(Effect.orDie);
      yield* announce;
    }),
    notes: Effect.fn("BotStore.notes")(function* (bot: BotRecord) {
      const rows = yield* sql<{
        readonly note_id: number;
        readonly thread_id: string;
        readonly line: string;
        readonly text: string;
        readonly written_at: string;
      }>`
        SELECT * FROM bot_notes WHERE bot_id = ${bot.botId}
        ORDER BY note_id DESC LIMIT ${NOTES_SHOWN}
      `.pipe(Effect.orDie);
      const lines = new Set(bot.notes.split("\n"));
      return rows
        .filter((row) => lines.has(row.line))
        .map((row): BotNote => ({
          noteId: Number(row.note_id),
          threadId: ThreadId.make(row.thread_id),
          text: row.text,
          at: row.written_at,
        }));
    }),
    /** False when the page has no room for it. */
    addNote: Effect.fn("BotStore.addNote")(function* (
      botId: string,
      note: { readonly threadId: ThreadId; readonly text: string; readonly line: string },
      fits: (notes: string) => boolean,
    ) {
      const added = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const bot = yield* get(botId);
            if (bot === null) return false;
            const notes = bot.notes.trim() === "" ? note.line : `${bot.notes}\n${note.line}`;
            if (!fits(notes)) return false;
            yield* sql`
              UPDATE bots SET notes = ${notes} WHERE bot_id = ${botId}
            `;
            yield* sql`
              INSERT INTO bot_notes (bot_id, thread_id, line, text, written_at)
              VALUES (${botId}, ${note.threadId}, ${note.line}, ${note.text}, ${yield* now})
            `;
            return true;
          }),
        )
        .pipe(Effect.orDie);
      yield* announce;
      return added;
    }),
    undoNote: Effect.fn("BotStore.undoNote")(function* (botId: string, noteId: number) {
      yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const bot = yield* get(botId);
            const [row] = yield* sql<{ readonly line: string }>`
              DELETE FROM bot_notes WHERE bot_id = ${botId} AND note_id = ${noteId} RETURNING line
            `;
            if (bot === null || row === undefined) return;
            const lines = bot.notes.split("\n");
            const at = lines.lastIndexOf(row.line);
            if (at === -1) return;
            yield* sql`
              UPDATE bots SET notes = ${lines.toSpliced(at, 1).join("\n")}
              WHERE bot_id = ${botId}
            `;
          }),
        )
        .pipe(Effect.orDie);
      yield* announce;
    }),
  };
});

export class BotStore extends Context.Service<BotStore, Effect.Success<typeof make>>()(
  "t3/bots/BotStore",
) {}

export const layer = Layer.effect(BotStore, make);
