import * as Schema from "effect/Schema";

import {
  GitRefName,
  ProjectId,
  ScheduledTaskId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { PlanAsker } from "./commander.ts";
import { ModelSelection } from "./modelSelection.ts";
import { RuntimeMode } from "./providerPolicy.ts";

const Between = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));

/** Codex cuts a text it gets beside the message at 4,000 bytes, and Fox adds its own rules. */
export const BOT_TEXT_MAX_BYTES = 3_000;
export const BOT_NOTE_MAX_LENGTH = 300;
const encoder = new TextEncoder();
export const botTextFits = (text: string) => encoder.encode(text).length <= BOT_TEXT_MAX_BYTES;
const BotText = Schema.String.check(
  Schema.makeFilter((text) => botTextFits(text) || `At most ${BOT_TEXT_MAX_BYTES} bytes.`),
);

export const BotIcon = Schema.Literals([
  "bot",
  "branch",
  "package",
  "sun",
  "search",
  "bell",
  "book",
  "wrench",
  "chart",
  "shield",
]);
export type BotIcon = typeof BotIcon.Type;

export const BOT_RUNS_PER_DAY = 4;
export const BOT_MINUTES_PER_RUN = 30;

export const BotProfile = Schema.Struct({
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(60)),
  icon: BotIcon,
  role: BotText,
  agent: ModelSelection,
  mode: RuntimeMode,
  projectId: ProjectId,
  runsPerDay: Between(1, 48),
  minutesPerRun: Between(1, 240),
});
export type BotProfile = typeof BotProfile.Type;

/** It goes into a command, so it holds nothing that a shell reads as more than a name. */
export const BotBranch = GitRefName.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/u));

export const BotWhen = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("time"),
    timeOfDay: TrimmedNonEmptyString.check(Schema.isPattern(/^([01]?\d|2[0-3]):([0-5]\d)$/)),
    /** 0 is Sunday. Every day when absent. */
    weekdays: Schema.optionalKey(Schema.Array(Between(0, 6)).check(Schema.isMinLength(1))),
  }),
  Schema.Struct({
    type: Schema.Literal("commit"),
    branch: BotBranch,
    /** `pushed` follows the branch on `origin`, `local` the branch in the project folder. */
    commits: Schema.Literals(["pushed", "local"]),
  }),
  Schema.Struct({ type: Schema.Literal("pull-request") }),
]);
export type BotWhen = typeof BotWhen.Type;

export const BotRoutineDraft = Schema.Struct({
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  prompt: TrimmedNonEmptyString.check(Schema.isMaxLength(8_000)),
  when: BotWhen,
});
export type BotRoutineDraft = typeof BotRoutineDraft.Type;

export const BotRoutine = Schema.Struct({
  taskId: ScheduledTaskId,
  ...BotRoutineDraft.fields,
  enabled: Schema.Boolean,
  /** The routine's own chat, once it ran. */
  threadId: Schema.NullOr(ThreadId),
  nextRunAt: Schema.NullOr(Schema.String),
  lastRunAt: Schema.NullOr(Schema.String),
  lastRunFailed: Schema.Boolean,
  /** The last run ended with "Nothing new". Older servers omit it. */
  foundNothing: Schema.optionalKey(Schema.Boolean),
  /** The newest line of its history: a kind of `ScheduledTaskHistoryEntry`, or a later one. */
  last: Schema.NullOr(
    Schema.Struct({
      kind: Schema.String,
      at: Schema.String,
      detail: Schema.NullOr(Schema.String),
    }),
  ),
});
export type BotRoutine = typeof BotRoutine.Type;

/** What the Bot wrote to its notes itself and nobody has undone. */
export const BotNote = Schema.Struct({
  noteId: Schema.Int,
  threadId: ThreadId,
  text: Schema.String,
  at: Schema.String,
});
export type BotNote = typeof BotNote.Type;

/** The last seven days. */
export const BotUsage = Schema.Struct({
  runs: Schema.Int,
  minutes: Schema.Int,
  /** Null where no agent told its tokens. */
  tokens: Schema.NullOr(Schema.Int),
  /** Some runs did not tell theirs, so the true number is higher. */
  tokensPartial: Schema.Boolean,
  costUsd: Schema.NullOr(Schema.Number),
});
export type BotUsage = typeof BotUsage.Type;

export const Bot = Schema.Struct({
  botId: TrimmedNonEmptyString,
  kind: Schema.Literals(["commander", "own"]),
  ...BotProfile.fields,
  notes: Schema.String,
  homeThreadId: ThreadId,
  state: Schema.Literals(["on", "paused"]),
  version: Schema.Int,
  routines: Schema.Array(BotRoutine),
  recentNotes: Schema.Array(BotNote),
  runsToday: Schema.Int,
  usage: BotUsage,
});
export type Bot = typeof Bot.Type;

export const BotList = Schema.Struct({
  bots: Schema.Array(Bot),
  /** Whether this client may make and change Bots and write to them. */
  mayDecide: Schema.Boolean,
  /** Whether this client can ask for that, or has. Absent when it may, or never can. */
  ask: Schema.optionalKey(Schema.Literals(["possible", "sent"])),
  /** Apps that ask. Only the Fox window on the computer itself gets them and can answer. */
  askers: Schema.optionalKey(Schema.Array(PlanAsker)),
});
export type BotList = typeof BotList.Type;

export const BotSubscribe = Schema.Struct({});

const OfBot = { botId: TrimmedNonEmptyString };
export const BotAction = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("make"),
    /** The same key again makes no second Bot. */
    key: TrimmedNonEmptyString.check(Schema.isMaxLength(100)),
    profile: BotProfile,
    /** Starts turned off. */
    routine: Schema.optionalKey(BotRoutineDraft),
  }),
  /** Makes the chat the Commander's, or gives the Commander there is. */
  Schema.Struct({
    action: Schema.Literal("make-commander"),
    threadId: ThreadId,
    /** The chat takes the place of the one that Commander has, and gets its plans. */
    replaces: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    action: Schema.Literal("change"),
    ...OfBot,
    /** The version the person saw. Another one by now refuses the change. */
    version: Schema.Int,
    profile: BotProfile,
    notes: BotText,
    /** The notes the person saw. What came and went since then stays so. */
    notesFrom: Schema.String,
  }),
  Schema.Struct({
    action: Schema.Literal("save-routine"),
    ...OfBot,
    taskId: Schema.optionalKey(ScheduledTaskId),
    routine: BotRoutineDraft,
  }),
  Schema.Struct({
    action: Schema.Literals([
      "turn-routine-on",
      "turn-routine-off",
      "try-routine",
      "delete-routine",
    ]),
    ...OfBot,
    taskId: ScheduledTaskId,
  }),
  Schema.Struct({ action: Schema.Literal("undo-note"), ...OfBot, noteId: Schema.Int }),
  Schema.Struct({
    /** `pause` and `stop` are open to everyone who may work here. */
    action: Schema.Literals(["pause", "resume", "stop", "delete"]),
    ...OfBot,
  }),
]);
export type BotAction = typeof BotAction.Type;

export class BotError extends Schema.TaggedError<BotError>()("BotError", {
  code: Schema.Literals(["not-a-person", "not-found", "other-version", "invalid", "failed"]),
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}
