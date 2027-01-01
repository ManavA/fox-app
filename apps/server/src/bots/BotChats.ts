import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThreadLineage,
  OrchestrationV2ServerCommand,
} from "@t3tools/contracts/orchestrationV2";
import { isRuntimeModeAbove, type RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import { McpInvocationContext } from "../mcp/McpInvocationContext.ts";

export interface BotChat {
  readonly botId: string;
  readonly kind: "commander" | "own";
  readonly name: string;
  readonly role: string;
  readonly notes: string;
  readonly mode: RuntimeMode;
  /** The routine whose chat it is. Null for the lasting chat. */
  readonly taskId: string | null;
  /** The chat is the Bot's own, not that of a worker it started. */
  readonly own: boolean;
}

interface ChatRef {
  readonly id: string;
  readonly lineage?:
    | Pick<OrchestrationV2AppThreadLineage, "rootThreadId" | "relationshipToParent">
    | undefined;
}

export interface BotChatsShape {
  readonly of: (chat: ChatRef) => Effect.Effect<BotChat | null>;
}
/** Which chats belong to a Bot. None wherever nothing provides it. */
export const BotChats = Context.Reference<BotChatsShape>("t3/bots/BotChats", {
  defaultValue: () => ({ of: () => Effect.succeed(null) }),
});

export const layer = Layer.effect(
  BotChats,
  Effect.map(SqlClient.SqlClient, (sql) => ({
    of: Effect.fn("BotChats.of")(function* ({ id, lineage }: ChatRef) {
      // A worker's chat is the Bot's too. A copy of a chat is not.
      const root = lineage?.relationshipToParent === "subagent" ? lineage.rootThreadId : id;
      const rows = yield* sql<{
        readonly thread_id: string;
        readonly task_id: string | null;
        readonly bot_id: string;
        readonly kind: BotChat["kind"];
        readonly name: string;
        readonly role: string;
        readonly notes: string;
        readonly runtime_mode: RuntimeMode;
      }>`
        SELECT c.thread_id, c.task_id, b.bot_id, b.kind, b.name, b.role, b.notes, b.runtime_mode
        FROM bot_chats AS c JOIN bots AS b ON b.bot_id = c.bot_id
        WHERE c.thread_id IN ${sql.in([id, root])}
        ORDER BY c.thread_id = ${id} DESC LIMIT 1
      `.pipe(Effect.orDie);
      const row = rows[0];
      return row === undefined
        ? null
        : {
            botId: row.bot_id,
            kind: row.kind,
            name: row.name,
            role: row.role,
            notes: row.notes,
            mode: row.runtime_mode,
            taskId: row.task_id,
            own: row.thread_id === id,
          };
    }),
  })),
);

/** The mode the chat runs in: a Bot's own, and for its workers never more than that. */
export const modeOf = (bot: BotChat | null, saved: RuntimeMode): RuntimeMode =>
  bot !== null && (bot.own || isRuntimeModeAbove(saved, bot.mode)) ? bot.mode : saved;

/**
 * Who sends the command that runs now: the client of a connection. Null where Fox itself acts, such
 * as its timers and what goes on after a restart.
 */
export const ActingClient = Context.Reference<Effect.Effect<"person" | "unknown"> | null>(
  "t3/bots/ActingClient",
  { defaultValue: () => null },
);

/** Set by the Bots service alone, for what it does to a Bot's chats and routines. */
export const ByBots = Context.Reference<boolean>("t3/bots/ByBots", {
  defaultValue: () => false,
});

/** What only the person does to a Bot's chat, and a Bot to no chat but its workers'. Stopping it stays open to everyone. */
const PERSON_ONLY: ReadonlySet<string> = new Set<OrchestrationV2ServerCommand["type"]>([
  "message.dispatch",
  "runtime-request.respond",
  "thread.user-input.dismiss",
  "thread.runtime-mode.set",
  "thread.interaction-mode.set",
  "thread.model-selection.set",
  "provider.switch",
  "thread.tool-overrides.set",
  "thread.metadata.update",
  "thread.workspace.move",
  "thread.merge_back",
  "thread.guest-share.open",
  "thread.archive",
  "thread.unarchive",
  "thread.delete",
  "checkpoint.rollback",
  "queue.resume",
  "queued-run.start",
  "queued-run.edit",
  "queued-run.reorder",
  "queued-run.split",
  "queued-runs.join",
  "queued-run.cancel",
  "queued-message.promote-to-steer",
  "prepared-run.retry",
]);

const BY_PERSON_ONLY =
  "This chat belongs to a Bot. Only its person writes to it, answers it or changes it.";
const BY_ITS_ROUTINES =
  "This chat belongs to a Bot. Scheduled tasks and goals do not send to it. Add a routine on the Bot's page.";
const MODE_ON_ITS_PAGE = "A Bot's permission is changed on its own page.";
const AGENT_ON_ITS_PAGE = "A Bot's agent is changed on its own page.";
const DELETE_THE_BOT =
  "This is the lasting chat of a Bot. Delete the Bot on its page, and the chat goes to the archive.";
const STARTS_NO_CHATS = "A Bot works in its own chats. Use delegate_task for a part of this work.";
export const STARTS_NO_RUNS =
  "A Bot starts no scheduled tasks, goals or workflows. Its person adds routines on the Bot's page.";

type ReadChat<E> = (threadId: ThreadId) => Effect.Effect<ChatRef, E>;

/** The Bot whose agent, or worker, calls a tool now. */
export const callingBot = Effect.fn("BotChats.callingBot")(function* <E>(
  bots: BotChatsShape,
  chatOf: ReadChat<E>,
) {
  const scope = Option.getOrUndefined(yield* Effect.serviceOption(McpInvocationContext));
  return scope?.thread === undefined
    ? null
    : yield* Effect.flatMap(chatOf(scope.thread.threadId), bots.of);
});

/** Fox itself only goes on with what already runs there, or hands over a report. */
const goesOn = (command: Extract<OrchestrationV2ServerCommand, { type: "message.dispatch" }>) =>
  command.scheduledTaskId === undefined &&
  (command.delegatedCompletion !== undefined ||
    command.notification !== undefined ||
    command.restartContinuationOfRunId !== undefined ||
    command.usageLimitContinuationOfRunId !== undefined ||
    command.steerFollowUpOfRunId !== undefined ||
    command.idleCompaction !== undefined);

/** Why this may not happen to the chat, or null. `chatOf` reads the chat with its lineage. */
export const refusal = Effect.fn("BotChats.refusal")(function* <E>(
  bots: BotChatsShape,
  command: OrchestrationV2ServerCommand,
  threadId: ThreadId,
  chatOf: ReadChat<E>,
) {
  if (yield* ByBots) return null;
  const starts = command.type === "thread.create" || command.type === "thread.fork";
  const delegates = command.type === "delegated_task.request";
  if (!starts && !delegates && !PERSON_ONLY.has(command.type)) return null;
  const tool = Option.isSome(yield* Effect.serviceOption(McpInvocationContext));
  const caller = yield* callingBot(bots, chatOf);
  if (starts) return caller === null ? null : STARTS_NO_CHATS;
  const bot = yield* Effect.flatMap(chatOf(threadId), bots.of);
  if (bot === null) return caller === null ? null : STARTS_NO_CHATS;
  const client = yield* ActingClient;
  const acting = tool ? "tool" : client === null ? "fox" : yield* client;
  // A Bot without its lasting chat would have no place to answer.
  if (
    (command.type === "thread.archive" || command.type === "thread.delete") &&
    bot.own &&
    bot.taskId === null
  )
    return DELETE_THE_BOT;
  if (delegates) return acting === "unknown" ? BY_PERSON_ONLY : null;
  if (command.type === "thread.runtime-mode.set") return MODE_ON_ITS_PAGE;
  const setsAgent =
    command.type === "thread.model-selection.set" || command.type === "provider.switch";
  if (acting === "unknown") return BY_PERSON_ONLY;
  if (acting === "person") return setsAgent && bot.own ? AGENT_ON_ITS_PAGE : null;
  if (acting === "tool") {
    if (!bot.own && caller?.botId === bot.botId) return null;
    return command.type === "message.dispatch" && goesOn(command) ? null : BY_PERSON_ONLY;
  }
  if (setsAgent && bot.own) return AGENT_ON_ITS_PAGE;
  if (command.type !== "message.dispatch") return null;
  return (bot.own ? goesOn(command) : command.scheduledTaskId === undefined)
    ? null
    : BY_ITS_ROUTINES;
});

/** The command without the agent that a message names: in a Bot's own chat its page decides that. */
export const withBotsAgent = Effect.fn("BotChats.withBotsAgent")(function* <E>(
  bots: BotChatsShape,
  command: OrchestrationV2ServerCommand,
  chatOf: ReadChat<E>,
) {
  if (command.type !== "message.dispatch" || command.modelSelection === undefined) return command;
  if (yield* ByBots) return command;
  const bot = yield* Effect.flatMap(chatOf(command.threadId), bots.of);
  if (bot?.own !== true) return command;
  const { modelSelection: _, ...rest } = command;
  return rest;
});
