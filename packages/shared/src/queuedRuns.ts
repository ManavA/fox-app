import type { MessageId } from "@t3tools/contracts/baseSchemas";
import {
  getProviderAttachmentLimitError,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
} from "@t3tools/contracts/chatAttachment";
import {
  COMPOSER_CONTEXT_MAX_RECORDS,
  COMPOSER_CONTEXT_MAX_SERIALIZED_CHARS,
} from "@t3tools/contracts/composerContext";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

import { expandAssistantCitationsForProvider } from "./assistantCitations.ts";
import { isSlashCommand } from "./composerTrigger.ts";

type Projection = Pick<OrchestrationV2ThreadProjection, "runs" | "messages">;

// Stored queue positions only order runs within one of these lanes; nothing keeps them comparable
// across lanes, so each lane is ordered by itself.
const LANES = ["completion", "notification", "message"] as const;

export function queueLane(
  message: Pick<OrchestrationV2ConversationMessage, "delegatedCompletion" | "notification">,
): (typeof LANES)[number] {
  if (message.delegatedCompletion !== undefined) return "completion";
  return message.notification === undefined ? "message" : "notification";
}

export const queuePositionOf = (run: OrchestrationV2Run): number =>
  run.queuePosition ?? run.ordinal;

export const byQueuePosition = (left: OrchestrationV2Run, right: OrchestrationV2Run): number =>
  queuePositionOf(left) - queuePositionOf(right) || left.ordinal - right.ordinal;

export function queuedRunsInDeliveryOrder(
  projection: Projection,
): ReadonlyArray<OrchestrationV2Run> {
  const queued = projection.runs.filter((run) => run.status === "queued");
  if (queued.length < 2) return queued;

  const queuedIds = new Set(queued.map((run) => run.userMessageId));
  const laneByMessageId = new Map<MessageId, (typeof LANES)[number]>();
  for (const message of projection.messages) {
    if (queuedIds.has(message.id)) laneByMessageId.set(message.id, queueLane(message));
  }
  queued.sort(byQueuePosition);
  const laneOf = (run: OrchestrationV2Run) => laneByMessageId.get(run.userMessageId) ?? "message";
  if (queued.every((run) => laneOf(run) === "message")) return queued;
  const lanes = LANES.map((lane) => ({
    runs: queued.filter((run) => laneOf(run) === lane),
    index: 0,
  }));
  // Each lane keeps its queue order and the lanes interleave by request time, so no kind can
  // hold another back while more of it keeps arriving.
  const ordered: Array<OrchestrationV2Run> = [];
  for (;;) {
    let next:
      | { readonly lane: (typeof lanes)[number]; readonly run: OrchestrationV2Run }
      | undefined;
    for (const lane of lanes) {
      const run = lane.runs[lane.index];
      if (
        run !== undefined &&
        (next === undefined ||
          DateTime.toEpochMillis(run.requestedAt) < DateTime.toEpochMillis(next.run.requestedAt))
      ) {
        next = { lane, run };
      }
    }
    if (next === undefined) return ordered;
    ordered.push(next.run);
    next.lane.index += 1;
  }
}

/** A message from the person that says the same thing inside a longer one. */
function canJoin(run: OrchestrationV2Run, message: OrchestrationV2ConversationMessage): boolean {
  return (
    message.createdBy === "user" &&
    message.delegatedCompletion === undefined &&
    message.notification === undefined &&
    message.scheduledTaskId === undefined &&
    message.senderThreadId === undefined &&
    message.linkedSender === undefined &&
    message.idleCompaction === undefined &&
    message.context?.guest === undefined &&
    run.freshContext !== true &&
    run.outputSchema === undefined &&
    run.waitsForUpdate !== true &&
    !isSlashCommand(message)
  );
}

const sameModel = (left: OrchestrationV2Run, right: OrchestrationV2Run) =>
  left.providerInstanceId === right.providerInstanceId &&
  JSON.stringify(left.modelSelection) === JSON.stringify(right.modelSelection);

export interface QueuedPart {
  readonly run: OrchestrationV2Run;
  readonly message: OrchestrationV2ConversationMessage;
}

/**
 * The asked messages that can go as one, in queue order. A message that has to stay on its own, such
 * as a command or one for another model, keeps its place, and a full message begins the next.
 */
export function queueJoinGroups(
  projection: Projection,
  asked?: ReadonlySet<OrchestrationV2Run["id"]>,
): ReadonlyArray<ReadonlyArray<QueuedPart>> {
  const messages = new Map(projection.messages.map((message) => [message.id, message]));
  const groups: Array<ReadonlyArray<QueuedPart>> = [];
  let parts: Array<QueuedPart> = [];
  let chars = 0;
  let recordChars = 0;
  const close = () => {
    if (parts.length > 1) groups.push(parts);
    parts = [];
    chars = 0;
    recordChars = 0;
  };
  for (const run of queuedRunsInDeliveryOrder(projection)) {
    const message = messages.get(run.userMessageId);
    if (message === undefined || asked?.has(run.id) === false || !canJoin(run, message)) {
      close();
      continue;
    }
    const length = expandAssistantCitationsForProvider(message.text).length + 2;
    const context = JSON.stringify(message.context?.records ?? []).length;
    const files = parts.flatMap((part) => part.message.attachments);
    const records = parts.reduce(
      (total, part) => total + (part.message.context?.records.length ?? 0),
      message.context?.records.length ?? 0,
    );
    if (
      (parts[0] !== undefined && !sameModel(parts[0].run, run)) ||
      chars + length > PROVIDER_SEND_TURN_MAX_INPUT_CHARS ||
      recordChars + context > COMPOSER_CONTEXT_MAX_SERIALIZED_CHARS ||
      records > COMPOSER_CONTEXT_MAX_RECORDS ||
      getProviderAttachmentLimitError([...files, ...message.attachments]) !== undefined
    )
      close();
    parts.push({ run, message });
    chars += length;
    recordChars += context;
  }
  close();
  return groups;
}
