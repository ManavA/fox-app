import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThreadLineage,
  OrchestrationV2ServerCommand,
} from "@t3tools/contracts/orchestrationV2";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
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
        WHERE b.state <> 'deleted' AND c.thread_id IN ${sql.in([id, root])}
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

/** Whether the client that acts is one Fox does not know to be the person. */
export const ActsWithoutPerson = Context.Reference<Effect.Effect<boolean>>(
  "t3/bots/ActsWithoutPerson",
  { defaultValue: () => Effect.succeed(false) },
);

/** Set by the Bots service alone, for what it does to a Bot's chats and routines. */
export const ByBots = Context.Reference<boolean>("t3/bots/ByBots", {
  defaultValue: () => false,
});

/** What only the person does to a Bot's chat. Stopping it stays open to everyone. */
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
const MODE_ON_ITS_PAGE = "A Bot's permission is changed on its own page.";
const DELETE_THE_BOT =
  "This is the lasting chat of a Bot. Delete the Bot on its page, and the chat goes to the archive.";
const STARTS_NO_CHATS = "A Bot works in its own chats. Use delegate_task for a part of this work.";

/** Why this may not happen to the chat, or null. `chatOf` reads the chat with its lineage. */
export const refusal = Effect.fn("BotChats.refusal")(function* <E>(
  bots: BotChatsShape,
  command: OrchestrationV2ServerCommand,
  threadId: ThreadId,
  chatOf: (threadId: ThreadId) => Effect.Effect<ChatRef, E>,
) {
  // A Bot without its lasting chat would have no place to answer.
  if ((command.type === "thread.archive" || command.type === "thread.delete") && !(yield* ByBots)) {
    const bot = yield* Effect.flatMap(chatOf(threadId), bots.of);
    if (bot?.own === true && bot.taskId === null) return DELETE_THE_BOT;
  }
  const creates = command.type === "thread.create";
  if ((!creates && !PERSON_ONLY.has(command.type)) || (yield* ByBots)) return null;
  const setsMode = command.type === "thread.runtime-mode.set";
  const tool = yield* Effect.serviceOption(McpInvocationContext);
  const unknown = yield* Effect.flatten(ActsWithoutPerson);
  if (Option.isNone(tool) && !unknown && !setsMode) return null;
  const caller = Option.getOrUndefined(tool)?.thread?.threadId;
  const callerBot = caller === undefined ? null : yield* Effect.flatMap(chatOf(caller), bots.of);
  if (creates) return callerBot === null ? null : STARTS_NO_CHATS;
  const bot = yield* Effect.flatMap(chatOf(threadId), bots.of);
  if (bot === null) return null;
  if (setsMode) return MODE_ON_ITS_PAGE;
  if (!unknown) {
    // Fox composes these itself when a worker reports to its chat.
    if (
      command.type === "message.dispatch" &&
      (command.delegatedCompletion !== undefined || command.notification !== undefined)
    )
      return null;
    if (!bot.own && callerBot?.botId === bot.botId) return null;
  }
  return BY_PERSON_ONLY;
});
