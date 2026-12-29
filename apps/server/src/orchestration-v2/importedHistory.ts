import { nativeImportedUserText } from "../project/AgentSessionScanner.ts";
import { EventId, MessageId, TurnItemId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2DomainEvent,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

/** One message of a conversation that happened before its thread ran here. */
export interface ImportedHistoryMessage {
  readonly role: "user" | "assistant" | "reasoning";
  readonly text: string;
  readonly createdAt: string;
  readonly context?: OrchestrationMessageContext | undefined;
}

/**
 * The context a message keeps in another environment. Its files do not move with it, and guest
 * attribution names a share only the environment that opened it can vouch for.
 */
export function importableContext(
  context: OrchestrationMessageContext | undefined,
): OrchestrationMessageContext | undefined {
  const records = context?.records
    .filter(({ kind }) => kind !== "image" && kind !== "file")
    .map((record) => {
      if (
        record.kind !== "preview-annotation" ||
        !("screenshotContextId" in record) ||
        record.screenshotContextId === undefined
      ) {
        return record;
      }
      const { screenshotContextId: _removed, ...annotation } = record;
      return annotation;
    });
  return records?.length ? { version: 1, records } : undefined;
}

export type ImportedHistoryEntry =
  | ImportedHistoryMessage
  | ({
      readonly createdAt: string;
      readonly startedAt?: number;
      readonly completedAt?: number | null;
      readonly durationMs?: number;
      readonly status?: OrchestrationV2TurnItem["status"];
    } & (
      | {
          readonly type: "dynamic_tool";
          readonly toolName: string;
          readonly input: unknown;
          readonly output?: unknown;
        }
      | Pick<
          Extract<OrchestrationV2TurnItem, { type: "command_execution" }>,
          "type" | "input" | "output" | "cwd" | "exitCode"
        >
      | Pick<Extract<OrchestrationV2TurnItem, { type: "web_search" }>, "type" | "patterns">
      | Pick<
          Extract<OrchestrationV2TurnItem, { type: "file_change" }>,
          "type" | "fileName" | "operation" | "diffStr" | "oldStr" | "newStr" | "changes"
        >
    ));

// Extra items inherit the old wrapper's position. The padded suffix orders them within it.
export const importedExecItemId = (wrapper: TurnItemId, index: number): TurnItemId =>
  TurnItemId.make(`${wrapper}:exec-item:${String(index).padStart(6, "0")}`);

export const importedExecAnchorId = (id: TurnItemId): TurnItemId | undefined => {
  const match = /^((?:agent-session-import:v2|native-return):.+):exec-item:\d{6}$/u.exec(id);
  return match === null ? undefined : TurnItemId.make(match[1]!);
};

/**
 * The run-less events for one imported message. A thread marked `v1_import` hands these to its
 * first run as context. `prefix` names the importer, so two importers' ids never collide.
 */
export function importedMessageEvents(input: {
  readonly prefix: string;
  readonly threadId: ThreadId;
  readonly index: number;
  readonly message: ImportedHistoryEntry;
}): ReadonlyArray<OrchestrationV2DomainEvent> {
  const ordinal = input.index + 1;
  const suffix = String(input.index).padStart(6, "0");
  const messageId = MessageId.make(
    `${input.threadId}:${input.prefix.startsWith("native-return:") ? input.prefix + ":" : ""}${suffix}`,
  );
  const turnItemId = TurnItemId.make(`${input.prefix}:turn-item:${input.threadId}:${suffix}`);
  const at = DateTime.makeUnsafe(input.message.createdAt);
  const common = {
    id: turnItemId,
    threadId: input.threadId,
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "completed" as const,
    title: null,
    startedAt: at,
    completedAt: at,
    updatedAt: at,
  };
  const turnItemEvent = (payload: OrchestrationV2TurnItem): OrchestrationV2DomainEvent => ({
    id: EventId.make(turnItemId),
    type: "turn-item.updated",
    threadId: input.threadId,
    occurredAt: at,
    payload,
  });
  if ("type" in input.message) {
    const {
      createdAt: _createdAt,
      startedAt,
      completedAt,
      durationMs,
      status: recorded,
      ...activity
    } = input.message;
    const end = completedAt === null ? null : (completedAt ?? DateTime.toEpochMillis(at));
    const start =
      startedAt ?? (end === null ? DateTime.toEpochMillis(at) : end - (durationMs ?? 0));
    const status =
      recorded ??
      (activity.type === "command_execution" &&
      activity.exitCode !== undefined &&
      activity.exitCode !== 0
        ? "failed"
        : common.status);
    return [
      turnItemEvent({
        ...common,
        ...activity,
        status,
        startedAt: DateTime.makeUnsafe(start),
        completedAt: end === null ? null : DateTime.makeUnsafe(end),
      }),
    ];
  }
  if (input.message.role === "reasoning") {
    return [
      turnItemEvent({ ...common, type: "reasoning", text: input.message.text, streaming: false }),
    ];
  }
  const context =
    input.message.role === "user" ? importableContext(input.message.context) : undefined;
  const message: OrchestrationV2ConversationMessage = {
    createdBy: input.message.role === "user" ? "user" : "agent",
    creationSource: "server",
    id: messageId,
    threadId: input.threadId,
    runId: null,
    nodeId: null,
    role: input.message.role,
    text: input.message.text,
    attachments: [],
    ...(context ? { context } : {}),
    streaming: false,
    createdAt: at,
    updatedAt: at,
  };
  const turnItem: OrchestrationV2TurnItem =
    input.message.role === "user"
      ? {
          ...common,
          createdBy: "user",
          creationSource: "server",
          type: "user_message",
          messageId,
          inputIntent: "turn_start",
          text: input.message.text,
          attachments: [],
          ...(context ? { context } : {}),
        }
      : {
          ...common,
          type: "assistant_message",
          messageId,
          text: input.message.text,
          streaming: false,
        };
  return [
    {
      id: EventId.make(`${input.prefix}:message:${input.threadId}:${suffix}`),
      type: "message.updated",
      threadId: input.threadId,
      occurredAt: at,
      payload: message,
    },
    turnItemEvent(turnItem),
  ];
}

export const importedUserHistoryFilter = {
  runlessMessagesOnly: true,
  messageRoles: ["user"],
  turnItemRunIds: [null],
} as const;

export function repairImportedUserMessages(
  source: string,
  input: {
    readonly messages: ReadonlyArray<OrchestrationV2ConversationMessage>;
    readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
  },
): ReadonlyArray<OrchestrationV2DomainEvent> {
  const items = new Map(
    input.turnItems.flatMap((item) =>
      item.runId === null &&
      item.type === "user_message" &&
      (item.id.startsWith("agent-session-import:v2:turn-item:") ||
        item.id.startsWith("native-return:"))
        ? [[item.messageId, item] as const]
        : [],
    ),
  );
  const events: OrchestrationV2DomainEvent[] = [];
  for (const message of input.messages) {
    if (message.runId !== null || message.role !== "user") continue;
    const item = items.get(message.id);
    if (item === undefined) continue;
    const text = nativeImportedUserText(source, message.text);
    if (text === message.text) continue;
    const base = {
      threadId: message.threadId,
      occurredAt: message.updatedAt,
      cleanup: true as const,
    };
    if (text.trim().length === 0) {
      events.push({
        ...base,
        id: EventId.make(`imported-context:remove:${message.id}`),
        type: "imported-message.removed",
        payload: { messageId: message.id, turnItemId: item.id },
      });
    } else {
      events.push(
        {
          ...base,
          id: EventId.make(`imported-context:message:${message.id}`),
          type: "message.updated",
          payload: { ...message, text },
        },
        {
          ...base,
          id: EventId.make(`imported-context:item:${item.id}`),
          type: "turn-item.updated",
          payload: { ...item, text },
        },
      );
    }
  }
  return events;
}
