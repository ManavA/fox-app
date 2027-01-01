import { expect, it } from "@effect/vitest";
import { CommandId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { Bot, BotWhen } from "@t3tools/contracts/bots";
import type { OrchestrationV2Command } from "@t3tools/contracts/orchestrationV2";
import type { ScheduledTaskUpsertInput } from "@t3tools/contracts/scheduledTask";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import {
  act,
  addWorker,
  asAgentOf,
  asPerson,
  commits,
  dispatch,
  made,
  message,
  now,
  outputs,
  pass,
  profile,
  projectId,
  remoteAt,
  sentPrompts,
  sha,
  stopsOf,
  turnOn,
  why,
  withBots,
} from "../../testkit/BotFixtures.ts";
import * as threadAccess from "../mcp/threadAccess.ts";
import { ScheduledTaskService } from "../scheduledTasks/ScheduledTaskService.ts";
import * as Bots from "./Bots.ts";

const everyMinute: ScheduledTaskUpsertInput = {
  title: "Again",
  prompt: "Go on.",
  enabled: true,
  schedule: { type: "interval", everyMs: 60_000 },
  projectId,
  threadId: null,
  workspaceStrategy: { type: "root" },
  modelSelection: profile.agent,
  runtimeMode: "approval-required",
  interactionMode: "default",
};
const save = (input: Partial<ScheduledTaskUpsertInput>) =>
  Effect.flatMap(ScheduledTaskService, (tasks) => tasks.upsert({ ...everyMinute, ...input }));
const create = (id: string, runtimeMode: "full-access" | "approval-required") =>
  dispatch({
    type: "thread.create",
    createdBy: "user",
    creationSource: "web",
    commandId: CommandId.make(id),
    threadId: ThreadId.make(id),
    projectId,
    title: "Plans",
    modelSelection: profile.agent,
    runtimeMode,
    interactionMode: "default",
    branch: null,
    worktreePath: null,
  });
const tryIt = (bot: Bot) =>
  act({ action: "try-routine", botId: bot.botId, taskId: bot.routines[0]!.taskId }).pipe(
    Effect.map((after) => after!.routines[0]!.threadId!),
  );
const setRuns = (status: string) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`
      UPDATE orchestration_v2_projection_runs SET status = ${status},
        payload_json = json_set(payload_json, '$.status', ${status})
    `,
  );
const halfMinutes = (count: number) =>
  Effect.forEach(Array.from({ length: count }), () => TestClock.adjust("30 seconds"), {
    discard: true,
  });
const daily: BotWhen = { type: "time", timeOfDay: "09:00" };

it.effect("no scheduled task sends to a Bot's chat, not even one from before it was a Bot's", () =>
  withBots(
    Effect.gen(function* () {
      const bot = yield* made();
      const refused = yield* Effect.flip(save({ threadId: bot.homeThreadId }));
      expect(refused.message).toContain("belongs to a Bot");
      const threadId = ThreadId.make("thread:plans");
      yield* create(threadId, "approval-required");
      yield* save({ threadId });
      yield* act({ action: "make-commander", threadId });
      yield* pass("3 minutes");
      expect(yield* sentPrompts).toEqual([]);
    }),
  ),
);

it.effect("a Bot's agent gives itself no work outside its routines", () =>
  withBots(
    Effect.gen(function* () {
      const bot = yield* made();
      yield* asPerson(dispatch(message(bot.homeThreadId, "first")));
      yield* setRuns("completed");
      yield* create("thread:other", "approval-required");
      const agent = asAgentOf(bot.homeThreadId);
      for (const threadId of [null, bot.homeThreadId]) {
        expect((yield* Effect.flip(agent(save({ threadId })))).message).toContain("Bot");
      }
      const fork: OrchestrationV2Command = {
        type: "thread.fork",
        createdBy: "agent",
        creationSource: "mcp",
        commandId: CommandId.make("fork"),
        sourceThreadId: bot.homeThreadId,
        targetThreadId: ThreadId.make("thread:fork"),
        sourcePoint: { type: "thread" } as never,
      };
      expect(yield* why(agent(dispatch(fork)))).toContain("A Bot works in its own chats");
      const elsewhere = agent(dispatch(message(ThreadId.make("thread:other"), "elsewhere")));
      expect(yield* why(elsewhere)).toContain("A Bot works in its own chats");
      yield* pass("3 minutes");
      expect(yield* sentPrompts).toHaveLength(1);
    }),
  ),
);

it.effect("Fox itself starts nothing in a Bot's chat but routines, and goes on with a run", () =>
  withBots(
    Effect.gen(function* () {
      const bot = yield* made();
      const byFox = {
        ...message(bot.homeThreadId, "goal"),
        createdBy: "agent",
        creationSource: "server",
      } as OrchestrationV2Command;
      expect(yield* why(dispatch(byFox))).toMatch(/\bBot\b/u);
      yield* dispatch({
        ...byFox,
        commandId: CommandId.make("report"),
        messageId: MessageId.make("report"),
        notification: { source: { kind: "system" }, outcome: "updated", summary: "Done" },
      } as OrchestrationV2Command);
      expect(yield* sentPrompts).toHaveLength(1);
    }),
  ),
);

it.effect("a lower permission reaches workers and archived chats, once nothing works", () =>
  withBots(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const full = { ...profile, mode: "full-access" as const };
      const bot = (yield* act({
        action: "make",
        key: "one",
        profile: full,
        routine: { title: "Daily", prompt: "Look.", when: daily },
      }))!;
      const chat = yield* tryIt(bot);
      yield* setRuns("completed");
      const worker = yield* addWorker(chat, "thread:worker", "full-access");
      const lower = act({
        action: "change",
        botId: bot.botId,
        version: 1,
        profile,
        notes: "",
        notesFrom: "",
      });
      expect((yield* Effect.flip(lower)).message).toContain("Stop it first");
      expect((yield* now(bot)).mode).toBe("full-access");
      yield* setRuns("completed");
      yield* asPerson(
        dispatch({ type: "thread.archive", commandId: CommandId.make("away"), threadId: chat }),
      );
      const limits = asAgentOf(chat)(threadAccess.loadCaller());
      expect((yield* limits).limits.runtimeMode).toBe("full-access");
      yield* lower;
      expect((yield* limits).limits.runtimeMode).toBe("approval-required");
      expect(
        yield* sql`
          SELECT runtime_mode FROM orchestration_v2_projection_threads WHERE thread_id = ${worker}
        `,
      ).toEqual([{ runtime_mode: "approval-required" }]);
    }),
  ),
);

it.effect("the Commander starts Supervised when its chat had Full access", () =>
  withBots(
    Effect.gen(function* () {
      const threadId = ThreadId.make("thread:plans");
      yield* create(threadId, "full-access");
      const commander = yield* act({ action: "make-commander", threadId });
      expect(commander).toMatchObject({ mode: "approval-required" });
    }),
  ),
);

it.effect("routines due at one time share the day's runs", () =>
  withBots(
    Effect.gen(function* () {
      remoteAt(sha("a"));
      const bot = (yield* act({
        action: "make",
        key: "one",
        profile: { ...profile, runsPerDay: 2 },
      }))!;
      for (const title of ["a", "b", "c", "d"]) {
        yield* act({
          action: "save-routine",
          botId: bot.botId,
          routine: { title, prompt: title, when: commits },
        });
      }
      for (const { taskId } of (yield* now(bot)).routines)
        yield* act({ action: "turn-routine-on", botId: bot.botId, taskId });
      yield* pass("6 minutes");
      remoteAt(sha("b"));
      yield* pass("5 minutes");
      expect(yield* sentPrompts).toHaveLength(2);
      const kinds = (yield* now(bot)).routines.map(({ last }) => last?.kind).toSorted();
      expect(kinds).toEqual(["bot_limit", "bot_limit", "started", "started"]);
    }),
  ),
);

it.effect("a change whose run a crash kept from starting is still news afterwards", () =>
  withBots(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const bot = yield* made({ type: "pull-request" });
      const pullRequests = (second: string) => {
        outputs.current = JSON.stringify([
          { number: 1, headRefOid: sha("a") },
          { number: 2, headRefOid: sha(second) },
        ]);
      };
      pullRequests("b");
      yield* turnOn(bot);
      yield* pass("6 minutes");
      pullRequests("c");
      yield* sql`
        CREATE TRIGGER crash BEFORE INSERT ON orchestration_command_receipts
        WHEN NEW.command_id LIKE 'scheduled-task:%' BEGIN SELECT RAISE(ABORT, 'crash'); END
      `;
      const marked = sql<{ readonly print: string }>`
        SELECT print FROM marked WHERE print LIKE 'sending:%' LIMIT 1
      `;
      yield* sql`CREATE TABLE marked (print TEXT)`;
      yield* sql`
        CREATE TRIGGER marks AFTER UPDATE OF gate_printed ON scheduled_tasks
        BEGIN INSERT INTO marked VALUES (NEW.gate_printed); END
      `;
      yield* pass("5 minutes");
      const [left] = yield* marked;
      yield* sql`DROP TRIGGER crash`;
      yield* sql`DROP TRIGGER marks`;
      yield* sql`UPDATE scheduled_tasks SET gate_printed = ${left!.print}`;
      yield* pass("5 minutes");
      const [sent] = yield* sentPrompts;
      expect(sent!.text).toContain(`#2 ${sha("c")}`);
      expect(sent!.text).not.toContain("#1");
    }),
  ),
);

it.effect("Stop, the time limit and the next run all see the workers of a Bot", () =>
  withBots(
    Effect.gen(function* () {
      const bots = yield* Bots.Bots;
      yield* Effect.forkScoped(bots.start);
      const bot = yield* made(daily);
      const chat = yield* tryIt(bot);
      yield* setRuns("completed");
      const worker = yield* addWorker(chat, "thread:worker", "approval-required");
      expect((yield* Effect.flip(tryIt(bot))).message).toContain("has not ended");
      yield* act({ action: "stop", botId: bot.botId });
      expect((yield* stopsOf(chat)).length + (yield* stopsOf(worker)).length).toBeGreaterThan(0);
      const before = (yield* stopsOf(chat)).length;
      yield* setRuns("running");
      yield* halfMinutes(50);
      expect(yield* stopsOf(chat)).toHaveLength(before);
      yield* halfMinutes(14);
      expect((yield* stopsOf(chat)).length).toBeGreaterThan(before);
    }),
  ),
);

it.effect("a report of a worker goes on with the time of its run", () =>
  withBots(
    Effect.gen(function* () {
      const bots = yield* Bots.Bots;
      yield* Effect.forkScoped(bots.start);
      const chat = yield* tryIt(yield* made(daily));
      yield* setRuns("running");
      yield* halfMinutes(40);
      yield* setRuns("completed");
      yield* dispatch({
        ...message(chat, "report"),
        createdBy: "agent",
        creationSource: "server",
        notification: { source: { kind: "system" }, outcome: "updated", summary: "Done" },
      } as OrchestrationV2Command);
      yield* setRuns("running");
      yield* halfMinutes(26);
      expect((yield* stopsOf(chat)).length).toBeGreaterThan(0);
    }),
  ),
);

it.effect("Pause counts also while Fox looks for something new", () =>
  withBots(
    Effect.gen(function* () {
      remoteAt(sha("a"));
      const bot = yield* made(commits);
      yield* turnOn(bot);
      yield* pass("6 minutes");
      remoteAt(sha("b"));
      const sql = yield* SqlClient.SqlClient;
      outputs.meanwhile = Effect.orDie(Effect.asVoid(sql`UPDATE bots SET state = 'paused'`));
      yield* pass("5 minutes");
      outputs.meanwhile = Effect.void;
      expect(yield* sentPrompts).toEqual([]);
      expect((yield* now(bot)).routines[0]!.last?.kind).toBe("bot_paused");
    }),
  ),
);

it.effect("a held message in a routine's chat does not stop the next run", () =>
  withBots(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const bot = yield* made(daily);
      const chat = yield* tryIt(bot);
      yield* setRuns("running");
      yield* asPerson(dispatch(message(chat, "later")));
      yield* act({ action: "stop", botId: bot.botId });
      yield* sql`
        UPDATE orchestration_v2_projection_runs SET status = 'cancelled',
          payload_json = json_set(payload_json, '$.status', 'cancelled')
        WHERE status = 'running'
      `;
      yield* TestClock.adjust("1 minute");
      yield* tryIt(bot);
      const texts = (yield* sentPrompts).map(({ text }) => text);
      expect(texts.filter((text) => text === "Look at the change.")).toHaveLength(2);
      const [last] = yield* sql<{ readonly status: string; readonly held: number | null }>`
        SELECT r.status, json_extract(r.payload_json, '$.queueHeld') AS held
        FROM orchestration_v2_projection_runs AS r
        JOIN orchestration_v2_projection_messages AS m ON m.run_id = r.run_id
        WHERE json_extract(m.payload_json, '$.text') = 'Look at the change.'
        ORDER BY r.ordinal DESC LIMIT 1
      `;
      expect(last).toMatchObject({ held: null });
      expect(last!.status).not.toBe("queued");
    }),
  ),
);

it.effect("a broken task of someone else does not end the time limit", () =>
  withBots(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const bots = yield* Bots.Bots;
      yield* Effect.forkScoped(bots.start);
      const bot = yield* made(daily);
      const other = yield* save({});
      yield* sql`UPDATE scheduled_tasks SET schedule_json = '{' WHERE task_id = ${other.task!.id}`;
      const chat = yield* tryIt(bot);
      yield* setRuns("running");
      yield* halfMinutes(66);
      expect((yield* stopsOf(chat)).length).toBeGreaterThan(0);
    }),
  ),
);

it.effect("a Bot deleted while its first run starts keeps no chat", () =>
  withBots(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const bot = yield* made(daily);
      yield* sql`
        CREATE TRIGGER gone AFTER INSERT ON bot_chats WHEN NEW.task_id IS NOT NULL
        BEGIN
          UPDATE bots SET state = 'deleted', role = '', notes = '';
          DELETE FROM scheduled_tasks;
        END
      `;
      yield* Effect.ignore(tryIt(bot));
      const bots = yield* Bots.Bots;
      yield* Effect.forkScoped(bots.start);
      yield* halfMinutes(2);
      expect(yield* sentPrompts).toHaveLength(1);
      expect(
        yield* sql`
          SELECT thread_id FROM orchestration_v2_projection_threads
          WHERE archived_at IS NULL AND thread_id <> ${bot.homeThreadId}
        `,
      ).toEqual([]);
    }),
  ),
);

it.effect("a run that waits for its person holds up no clean-up of other Bots", () =>
  withBots(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const bots = yield* Bots.Bots;
      yield* Effect.forkScoped(bots.start);
      const other = (yield* act({ action: "make", key: "two", profile }))!;
      yield* tryIt(yield* made(daily));
      yield* setRuns("waiting");
      yield* halfMinutes(2);
      yield* sql`
        UPDATE orchestration_v2_projection_threads SET deleted_at = '2026-12-30'
        WHERE thread_id = ${other.homeThreadId}
      `;
      yield* halfMinutes(3);
      expect((yield* bots.list).map(({ botId }) => botId)).toEqual(["bot:one"]);
    }),
  ),
);

it.effect("a branch that is not there is an error, and a later good look clears it", () =>
  withBots(
    Effect.gen(function* () {
      outputs.current = "";
      const bot = yield* made(commits);
      yield* turnOn(bot);
      yield* pass("6 minutes");
      const routine = Effect.map(now(bot), ({ routines }) => routines[0]!);
      expect(yield* routine).toMatchObject({
        lastRunFailed: true,
        last: { kind: "check_failed", detail: expect.stringContaining("main") },
      });
      remoteAt(sha("a"));
      yield* pass("5 minutes");
      expect(yield* routine).toMatchObject({
        lastRunFailed: false,
        last: { kind: "nothing_to_do", detail: null },
      });
    }),
  ),
);

it.effect("another agent reaches the lasting chat, and the chat itself cannot change it", () =>
  withBots(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const bot = yield* made();
      const other = { ...profile.agent, model: "gpt-5.4" };
      const inChat = asPerson(
        dispatch({
          type: "thread.model-selection.set",
          commandId: CommandId.make("model"),
          threadId: bot.homeThreadId,
          modelSelection: other,
        }),
      );
      expect(yield* why(inChat)).toBe("A Bot's agent is changed on its own page.");
      yield* asPerson(
        dispatch({
          ...message(bot.homeThreadId, "with-model"),
          modelSelection: other,
        } as OrchestrationV2Command),
      );
      const model = Effect.map(
        sql<{ readonly model: string }>`
          SELECT json_extract(payload_json, '$.modelSelection.model') AS model
          FROM orchestration_v2_projection_threads WHERE thread_id = ${bot.homeThreadId}
        `,
        ([row]) => row!.model,
      );
      expect(yield* model).toBe("gpt-5.5");
      yield* setRuns("running");
      const change = act({
        action: "change",
        botId: bot.botId,
        version: 1,
        profile: { ...profile, agent: other },
        notes: "",
        notesFrom: "",
      });
      expect((yield* Effect.flip(change)).message).toContain("Stop it first");
      expect(yield* now(bot)).toMatchObject({ version: 1, agent: profile.agent });
      yield* setRuns("completed");
      yield* change;
      expect(yield* model).toBe("gpt-5.4");
    }),
  ),
);

it.effect("a Bot needs a named model, and the refusal speaks of a Bot", () =>
  withBots(
    Effect.gen(function* () {
      const agent = { ...profile.agent, model: "auto" };
      const refused = yield* Effect.flip(
        act({ action: "make", key: "one", profile: { ...profile, agent } }),
      );
      expect(refused.message).toContain("A Bot");
    }),
  ),
);

it.effect("notes that came or went meanwhile do not stand in the way of a change", () =>
  withBots(
    Effect.gen(function* () {
      const bot = yield* made();
      const bots = yield* Bots.Bots;
      yield* bots.note(bot.homeThreadId, "Wrong.");
      const seen = yield* now(bot);
      yield* act({ action: "undo-note", botId: bot.botId, noteId: seen.recentNotes[0]!.noteId });
      yield* bots.note(bot.homeThreadId, "New.");
      yield* act({
        action: "change",
        botId: bot.botId,
        version: seen.version,
        profile: { ...profile, role: "Be short." },
        notes: `- Mine.\n${seen.notes}`,
        notesFrom: seen.notes,
      });
      expect(yield* now(bot)).toMatchObject({
        role: "Be short.",
        notes: "- Mine.\n- New. (chat, 2026-12-30)",
      });
    }),
  ),
);
