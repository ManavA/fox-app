import { CommandId, ScheduledTaskId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type Bot,
  type BotAction,
  BOT_MINUTES_PER_RUN,
  BOT_NOTE_MAX_LENGTH,
  BOT_RUNS_PER_DAY,
  BotError,
  type BotList,
  type BotProfile,
  type BotRoutineDraft,
  botTextFits,
} from "@t3tools/contracts/bots";
import { isRuntimeModeAbove } from "@t3tools/contracts/providerPolicy";
import type { ChatUsage } from "@t3tools/contracts/chatUsage";
import { isAutomaticModel } from "@t3tools/shared/model";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import type { AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import * as Commander from "../commander/Commander.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { userFacingDispatchErrorMessage } from "../orchestration-v2/UserFacingErrors.ts";
import { ScheduledTaskService } from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ChatUsageService from "../usage/ChatUsageService.ts";
import { BotChats, ByBots } from "./BotChats.ts";
import { botCheck, botSchedule } from "./botEvents.ts";
import { mergedNotes, noteLine } from "./botInstructions.ts";
import { runsSince, startOfDay } from "./botRuns.ts";
import * as BotStore from "./BotStore.ts";

const LOOK_EVERY = Duration.seconds(30);
const USAGE_DAYS = 7;

const failed = (code: BotError["code"], detail: string) => new BotError({ code, detail });
const NOT_A_PERSON =
  "Fox does not know that this app is yours: an agent can connect one with a command too. Ask on the Bots page, then choose Allow in the Fox window on the computer itself.";
/** Open to everyone who may work here: they only end work. */
const ENDS_WORK: ReadonlySet<BotAction["action"]> = new Set(["pause", "stop"]);

const localNow = DateTime.withCurrentZoneLocal(DateTime.nowInCurrentZone);

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const store = yield* BotStore.BotStore;
  const chats = yield* BotChats;
  const commander = yield* Commander.Commander;
  const tasks = yield* ScheduledTaskService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const usage = yield* ChatUsageService.ChatUsageService;
  const settings = yield* ServerSettings.ServerSettingsService;
  const random = yield* SecureRandom.SecureRandom;
  /** One change at a time, so that two windows cannot make the same Bot twice. */
  const lock = yield* Semaphore.make(1);

  const botAt = Effect.fnUntraced(function* (botId: string) {
    return (yield* store.get(botId)) ?? (yield* failed("not-found", "This Bot is gone."));
  });
  const commandId = Effect.map(Effect.orDie(random.uuidV4()), (uuid) =>
    CommandId.make(`server:bot:${uuid}`),
  );
  const told = (error: { readonly message: string }) =>
    failed("failed", userFacingDispatchErrorMessage(error) ?? error.message);

  const usageOf = Effect.fnUntraced(function* (botId: string, read: ReadonlyArray<ChatUsage>) {
    const since = DateTime.formatIso(DateTime.subtract(yield* DateTime.now, { days: USAGE_DAYS }));
    const ids = new Set<string>(yield* store.allChatIds(botId));
    const own = read.filter(({ threadId }) => ids.has(threadId));
    const costs = own.flatMap(({ costUsd }) => (costUsd === null ? [] : [costUsd]));
    return {
      runs: yield* store.runsInChats(botId, since),
      minutes: yield* store.minutesSince(botId, since),
      tokens:
        own.length === 0
          ? null
          : own.reduce((sum, chat) => sum + chat.inputTokens + chat.outputTokens, 0),
      tokensPartial: own.some(({ partial }) => partial),
      costUsd: costs.length === 0 ? null : costs.reduce((sum, cost) => sum + cost, 0),
    };
  });
  const recentUsage = Effect.gen(function* () {
    const since = DateTime.subtract(yield* DateTime.now, { days: USAGE_DAYS });
    return (yield* usage.read({ since: DateTime.formatIso(since) })).chats;
  }).pipe(Effect.orElseSucceed((): ReadonlyArray<ChatUsage> => []));

  const shown = Effect.fn("Bots.shown")(function* (
    bot: BotStore.BotRecord,
    read: ReadonlyArray<ChatUsage>,
  ) {
    return {
      ...bot,
      routines: yield* store.routines(bot.botId),
      recentNotes: yield* store.notes(bot),
      runsToday: yield* runsSince(bot.botId, startOfDay(yield* localNow)).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.map((runs) => runs.length),
        Effect.orDie,
      ),
      usage: yield* usageOf(bot.botId, read),
    } satisfies Bot;
  });
  const list = Effect.gen(function* () {
    const bots = yield* store.list;
    if (bots.length === 0) return [];
    const read = yield* recentUsage;
    return yield* Effect.forEach(bots, (bot) => shown(bot, read));
  });
  const shownAt = Effect.fnUntraced(function* (botId: string) {
    return yield* shown(yield* botAt(botId), yield* recentUsage);
  });

  const saveRoutine = Effect.fn("Bots.saveRoutine")(function* (
    bot: Pick<BotStore.BotRecord, "botId" | "agent" | "mode" | "projectId">,
    draft: BotRoutineDraft,
    taskId?: ScheduledTaskId,
  ) {
    const known = (yield* store.routines(bot.botId)).find((one) => one.taskId === taskId);
    if (taskId !== undefined && known === undefined) {
      return yield* failed("not-found", "This routine is gone.");
    }
    const check = botCheck(draft.when);
    const { task } = yield* tasks
      .upsert({
        ...(taskId === undefined ? {} : { id: taskId, requireExisting: true }),
        title: draft.title,
        prompt: draft.prompt,
        enabled: known?.enabled ?? false,
        schedule: botSchedule(draft.when),
        projectId: bot.projectId,
        ...(known?.threadId == null ? {} : { threadId: known.threadId }),
        threadMode: "fresh_session",
        sendMode: "queue",
        workspaceStrategy: { type: "root" },
        modelSelection: bot.agent,
        runtimeMode: bot.mode,
        interactionMode: "default",
        gateScript: check,
        gateWhen: "changed",
        whenAsleep: "run_once",
      })
      .pipe(Effect.mapError(told));
    yield* store.bindRoutine(bot.botId, task.id, draft.when);
  });

  const checkProfile = Effect.fnUntraced(function* (profile: BotProfile) {
    if (isAutomaticModel(profile.agent.model)) {
      return yield* failed("invalid", "A Bot needs a model by name. Choose one instead of Auto.");
    }
    yield* commander
      .checkAgent(profile)
      .pipe(Effect.mapError((error) => failed("invalid", error.detail)));
  });

  const makeBot = Effect.fn("Bots.make")(function* (
    { key, profile, routine }: Extract<BotAction, { action: "make" }>,
    by: string,
  ) {
    const botId = `bot:${key}`;
    if ((yield* store.get(botId)) !== null) return yield* shownAt(botId);
    yield* checkProfile(profile);
    const homeThreadId = ThreadId.make(`thread:bot-home:${key}`);
    yield* threads
      .dispatch({
        type: "thread.create",
        commandId: CommandId.make(`server:bot-home:${key}`),
        threadId: homeThreadId,
        projectId: profile.projectId,
        title: profile.name,
        titleRenamed: true,
        modelSelection: profile.agent,
        runtimeMode: profile.mode,
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      })
      .pipe(Effect.mapError(told));
    yield* store.add({ ...profile, botId, kind: "own", homeThreadId }, by);
    if (routine !== undefined) yield* saveRoutine({ ...profile, botId }, routine);
    return yield* shownAt(botId);
  });

  /**
   * The Bot's row decides what its next answer runs with. This moves what its chats show. What a
   * busy chat refuses, the next change of the Bot repeats.
   */
  const matchChats = Effect.fn("Bots.matchChats")(function* (bot: BotStore.BotRecord) {
    const chats = yield* store.chats(bot.botId);
    const workers = yield* store.workers(bot.botId);
    const send = (command: Parameters<typeof threads.dispatch>[0]) =>
      threads
        .dispatch(command)
        .pipe(
          Effect.catch((error) =>
            Effect.logWarning("Could not match a Bot's chat with its page", { error }),
          ),
        );
    const lower = workers.filter(({ mode }) => isRuntimeModeAbove(mode, bot.mode));
    for (const { threadId } of [...chats.filter(({ mode }) => mode !== bot.mode), ...lower]) {
      yield* send({
        type: "thread.runtime-mode.set",
        commandId: yield* commandId,
        threadId,
        runtimeMode: bot.mode,
      });
    }
    for (const { threadId, agent, archived } of chats) {
      if (threadId !== bot.homeThreadId || archived || Equal.equals(agent, bot.agent)) continue;
      yield* send({
        type: "thread.model-selection.set",
        commandId: yield* commandId,
        threadId,
        modelSelection: bot.agent,
      });
    }
  });

  const makeCommander = Effect.fn("Bots.makeCommander")(function* (
    requested: ThreadId,
    by: string,
    session: AuthenticatedSession,
    replaces: boolean,
  ) {
    const existing = (yield* store.list).find(({ kind }) => kind === "commander");
    if (existing !== undefined && replaces && existing.homeThreadId !== requested) {
      return yield* replaceCommander(existing, requested, by);
    }
    if (existing !== undefined) return yield* shownAt(existing.botId);
    const threadId = (yield* commander.liveChat) ?? requested;
    const chat = yield* threads.getThreadShell(threadId).pipe(Effect.mapError(told));
    if (chat === null || chat.deletedAt !== null || chat.archivedAt !== null) {
      return yield* failed("not-found", "This chat is gone.");
    }
    if ((yield* chats.of(chat)) !== null) {
      return yield* failed("invalid", "This chat belongs to another Bot.");
    }
    yield* commander.registerChat(threadId, session).pipe(Effect.mapError(told));
    yield* store.add(
      {
        botId: "commander",
        kind: "commander",
        name: "Commander",
        icon: "branch",
        role: "",
        agent: chat.modelSelection,
        // The person's own default for new chats. Other Bots start Supervised.
        mode: chat.runtimeMode,
        projectId: chat.projectId,
        homeThreadId: threadId,
        runsPerDay: BOT_RUNS_PER_DAY,
        minutesPerRun: BOT_MINUTES_PER_RUN,
      },
      by,
    );
    yield* matchChats(yield* botAt("commander"));
    return yield* shownAt("commander");
  });

  /** The plans come along. The former chat goes to the archive with the day in its name. */
  const replaceCommander = Effect.fn("Bots.replaceCommander")(function* (
    bot: BotStore.BotRecord,
    threadId: ThreadId,
    by: string,
  ) {
    const chat = yield* threads.getThreadShell(threadId).pipe(Effect.mapError(told));
    if (chat === null || chat.deletedAt !== null || chat.archivedAt !== null) {
      return yield* failed("not-found", "This chat is gone.");
    }
    if ((yield* chats.of(chat)) !== null) {
      return yield* failed("invalid", "This chat belongs to another Bot.");
    }
    const former = bot.homeThreadId;
    const works = [...(yield* store.chats(bot.botId)), ...(yield* store.workers(bot.botId))];
    if (works.some(({ busy }) => busy)) {
      return yield* failed(
        "invalid",
        "Commander works now. Stop it first, or wait until it is done.",
      );
    }
    yield* commander.moveChat(former, threadId);
    yield* store.moveHome(
      bot,
      {
        agent: chat.modelSelection,
        mode: chat.runtimeMode,
        projectId: chat.projectId,
        homeThreadId: threadId,
      },
      by,
    );
    yield* threads
      .dispatch({
        type: "thread.metadata.update",
        commandId: yield* commandId,
        threadId: former,
        title: `Commander, ${DateTime.formatIsoDate(yield* localNow)}`,
      })
      .pipe(Effect.mapError(told));
    yield* threads
      .dispatch({ type: "thread.archive", commandId: yield* commandId, threadId: former })
      .pipe(Effect.mapError(told));
    return yield* shownAt(bot.botId);
  });

  const change = Effect.fn("Bots.change")(function* (
    { botId, version, profile, notes, notesFrom }: Extract<BotAction, { action: "change" }>,
    by: string,
  ) {
    const before = yield* botAt(botId);
    if (profile.projectId !== before.projectId) {
      return yield* failed("invalid", "A Bot stays in its project. Make another one there.");
    }
    yield* checkProfile(profile);
    if (before.version !== version) {
      return yield* failed("other-version", "The Bot changed. Look at it again first.");
    }
    const moves = before.mode !== profile.mode || !Equal.equals(before.agent, profile.agent);
    const works = [...(yield* store.chats(botId)), ...(yield* store.workers(botId))].some(
      ({ busy }) => busy,
    );
    if (moves && works) {
      return yield* failed(
        "invalid",
        "The Bot works now. Stop it first, then change its agent or permission.",
      );
    }
    const changed = yield* store.change(
      botId,
      version,
      profile,
      (now) => {
        const merged = mergedNotes(notesFrom, notes, now);
        return botTextFits(merged) ? merged : null;
      },
      by,
    );
    if (changed === "other-version") {
      return yield* failed("other-version", "The Bot changed. Look at it again first.");
    }
    if (changed === "no-room") {
      return yield* failed("invalid", "The Bot added notes meanwhile. Shorten the notes first.");
    }
    const after = yield* botAt(botId);
    for (const routine of yield* store.routines(botId)) {
      yield* saveRoutine(after, routine, routine.taskId);
    }
    yield* matchChats(after);
    if (before.name !== after.name) {
      yield* threads
        .dispatch({
          type: "thread.metadata.update",
          commandId: yield* commandId,
          threadId: after.homeThreadId,
          title: after.name,
        })
        .pipe(Effect.mapError(told));
    }
    return yield* shownAt(botId);
  });

  const stopThread = Effect.fnUntraced(function* (threadId: ThreadId, reason: string) {
    yield* threads
      .dispatch({ type: "thread.stop", commandId: yield* commandId, threadId, reason })
      .pipe(Effect.mapError(told));
  });
  const stop = Effect.fn("Bots.stop")(function* (botId: string, reason: string) {
    for (const chat of yield* store.chats(botId)) {
      if (chat.busy) yield* stopThread(chat.threadId, reason);
    }
    // Stopping a chat stops what it delegated. This gets those that it no longer knows.
    for (const worker of yield* store.workers(botId)) {
      if (worker.busy) yield* stopThread(worker.threadId, reason);
    }
  });

  const finishDeletion = Effect.fn("Bots.finishDeletion")(function* (botId: string) {
    for (const { taskId } of yield* store.routines(botId)) {
      yield* tasks.delete({ id: taskId }).pipe(Effect.mapError(told));
    }
    yield* stop(botId, "The Bot was deleted.");
    for (const { threadId, archived } of yield* store.chats(botId)) {
      if (archived) continue;
      yield* threads
        .dispatch({ type: "thread.archive", commandId: yield* commandId, threadId })
        .pipe(Effect.mapError(told));
    }
    yield* store.forgetChats(botId);
    yield* store.announce;
  });
  const remove = Effect.fn("Bots.remove")(function* (botId: string) {
    yield* store.markDeleted(botId);
    yield* finishDeletion(botId);
  });

  const routineOf = Effect.fnUntraced(function* (botId: string, taskId: ScheduledTaskId) {
    const found = (yield* store.routines(botId)).some((routine) => routine.taskId === taskId);
    if (!found) return yield* failed("not-found", "This routine is gone.");
    return { id: taskId };
  });

  const act = Effect.fn("Bots.act")(
    function* (action: BotAction, session: AuthenticatedSession, label: Effect.Effect<string>) {
      if (!ENDS_WORK.has(action.action) && !(yield* commander.mayApprove(session))) {
        return yield* failed("not-a-person", NOT_A_PERSON);
      }
      const by = yield* label;
      if (action.action === "make") return yield* makeBot(action, by);
      if (action.action === "make-commander")
        return yield* makeCommander(action.threadId, by, session, action.replaces === true);
      const bot = yield* botAt(action.botId);
      switch (action.action) {
        case "change":
          return yield* change(action, by);
        case "save-routine":
          yield* saveRoutine(bot, action.routine, action.taskId);
          break;
        case "turn-routine-on":
        case "turn-routine-off":
          yield* tasks
            .setEnabled({
              ...(yield* routineOf(bot.botId, action.taskId)),
              enabled: action.action === "turn-routine-on",
            })
            .pipe(Effect.mapError(told));
          break;
        case "try-routine":
          yield* tasks
            .runNow(yield* routineOf(bot.botId, action.taskId))
            .pipe(Effect.mapError(told));
          break;
        case "delete-routine": {
          const { id } = yield* routineOf(bot.botId, action.taskId);
          yield* tasks.delete({ id }).pipe(Effect.mapError(told));
          break;
        }
        case "undo-note":
          yield* store.undoNote(bot.botId, action.noteId);
          break;
        case "pause":
          yield* store.setState(bot.botId, "paused");
          break;
        case "resume":
          yield* store.setState(bot.botId, "on");
          break;
        case "stop":
          yield* stop(bot.botId, "You stopped the Bot.");
          break;
        case "delete":
          yield* remove(bot.botId);
          return null;
      }
      yield* store.announce;
      return yield* shownAt(bot.botId);
    },
    Effect.provideService(ByBots, true),
    lock.withPermits(1),
  );

  /** What the Bot in this chat wants to keep. Only its own chats have this. */
  const note = Effect.fn("Bots.note")(function* (threadId: ThreadId, given: string) {
    const chat = yield* threads.getThreadShell(threadId).pipe(Effect.mapError(told));
    const bot = chat === null ? null : yield* chats.of(chat);
    if (chat === null || bot === null || !bot.own) {
      return yield* failed("invalid", "Only a Bot has notes, in its own chats.");
    }
    const text = given.replaceAll(/\s+/gu, " ").trim();
    if (text === "" || text.length > BOT_NOTE_MAX_LENGTH) {
      return yield* failed("invalid", `A note has 1 to ${BOT_NOTE_MAX_LENGTH} characters.`);
    }
    const date = DateTime.formatIsoDate(yield* localNow);
    const line = noteLine(text, bot.taskId === null ? "chat" : chat.title, date);
    if (!(yield* store.addNote(bot.botId, { threadId, text, line }, botTextFits))) {
      return yield* failed(
        "invalid",
        "The notes page is full. Tell your person, who can shorten it on the Bot's page.",
      );
    }
  });

  const watch = (session: AuthenticatedSession) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const own = Stream.fromSubscription(yield* PubSub.subscribe(store.changed));
        const access = Stream.fromSubscription(yield* PubSub.subscribe(commander.accessChanges));
        const now = Effect.gen(function* () {
          const { mayApprove: mayDecide, ...asking } = yield* commander.standing(session);
          return { bots: yield* list, mayDecide, ...asking } satisfies BotList;
        });
        return Stream.concat(
          Stream.fromEffect(now),
          Stream.mergeAll(
            [
              own,
              access,
              tasks.subscribeList().pipe(
                Stream.map(() => undefined),
                Stream.orElseSucceed(() => undefined),
              ),
            ],
            { concurrency: "unbounded" },
          ).pipe(
            Stream.debounce("50 millis"),
            Stream.mapEffect(() => now),
          ),
        );
      }),
    );

  /** What each routine's chat worked on last, and for how long. Waiting for the person is no work. */
  const worked = new Map<string, { occurrence: string | null; time: number; ended: Set<string> }>();
  let lookedAt: number | undefined;
  const endLongRuns = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    // A computer that slept did not work meanwhile.
    const passed = Math.min(now - (lookedAt ?? now), 2 * Duration.toMillis(LOOK_EVERY));
    lookedAt = now;
    for (const [chat, runs] of Map.groupBy(yield* store.working, ({ chat_id }) => chat_id)) {
      const { occurrence, minutes_per_run: minutes } = runs[0]!;
      const known = worked.get(chat);
      const entry =
        known?.occurrence === occurrence
          ? known
          : { occurrence, time: 0, ended: new Set<string>() };
      worked.set(chat, entry);
      entry.time += passed;
      // One that starts after the limit, such as the answer to a worker's report, ends at once.
      const fresh = runs.filter(({ run_id }) => !entry.ended.has(run_id));
      if (entry.time < Number(minutes) * 60_000 || fresh.length === 0) continue;
      for (const { run_id } of fresh) entry.ended.add(run_id);
      yield* stopThread(
        ThreadId.make(chat),
        `This run reached the limit of ${minutes} minutes.`,
      ).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Could not end a Bot's long run", { detail: error.detail }),
        ),
      );
    }
  });
  const finishLeftovers = Effect.gen(function* () {
    for (const botId of yield* store.leftovers()) yield* remove(botId);
  }).pipe(
    Effect.provideService(ByBots, true),
    lock.withPermits(1),
    Effect.catch((error) =>
      Effect.logWarning("Could not finish the deletion of a Bot", { detail: error.detail }),
    ),
  );

  /** Fox once made every Commander Supervised. Where the person never chose, new chats decide. */
  const followDefaultPermission = Effect.gen(function* () {
    if (!(yield* store.isForcedSupervised("commander"))) return;
    const bot = yield* botAt("commander");
    const mode = resolveProjectSettings(yield* settings.getSettings, bot.projectId).settings
      .defaultRuntimeMode;
    if (mode === bot.mode) return;
    yield* store.setMode(bot, mode, "Fox");
    yield* matchChats({ ...bot, mode });
  }).pipe(
    Effect.provideService(ByBots, true),
    lock.withPermits(1),
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not give Commander the permission of new chats", { cause }),
    ),
  );

  return {
    act,
    watch,
    note,
    list,
    start: Effect.andThen(finishLeftovers, endLongRuns).pipe(
      Effect.catchCause((cause) => Effect.logWarning("Could not look after the Bots", { cause })),
      Effect.andThen(Effect.sleep(LOOK_EVERY)),
      Effect.forever,
      (looks) => Effect.andThen(followDefaultPermission, looks),
    ),
  };
});

export class Bots extends Context.Service<Bots, Effect.Success<typeof make>>()("t3/bots/Bots") {}

export const layer = Layer.effect(Bots, make);
/** Ends runs over their time while the server runs. */
export const layerWatch = Layer.effectDiscard(
  Bots.pipe(Effect.flatMap((bots) => Effect.forkScoped(bots.start))),
);
