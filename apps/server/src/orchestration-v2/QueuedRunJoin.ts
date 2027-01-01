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
import { expandAssistantCitationsForProvider } from "@t3tools/shared/assistantCitations";
import { isAttachmentOnlyBootstrapPrompt } from "@t3tools/shared/composerContextReferences";
import { isSlashCommand } from "@t3tools/shared/composerTrigger";

import { moveQueuedRun, queuedRunsInDeliveryOrder } from "./QueuedRunOrder.ts";

type Projection = Pick<OrchestrationV2ThreadProjection, "runs" | "messages">;
type Content = Pick<OrchestrationV2ConversationMessage, "text" | "attachments" | "context">;

export interface JoinedRuns {
  readonly run: OrchestrationV2Run;
  readonly message: OrchestrationV2ConversationMessage;
  readonly content: Content;
  readonly others: ReadonlyArray<OrchestrationV2Run>;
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

function joinContent(contents: ReadonlyArray<Content>): Content {
  const texts = contents.map(({ text }) => text.trim());
  const written = texts.filter((text) => text !== "" && !isAttachmentOnlyBootstrapPrompt(text));
  const records = new Map(
    contents.flatMap(({ context }) =>
      (context?.records ?? []).map((record) => [record.contextId, record] as const),
    ),
  );
  return {
    text: written.length === 0 ? texts[0]! : written.join("\n\n"),
    attachments: [
      ...new Map(
        contents.flatMap(({ attachments }) => attachments.map((file) => [file.id, file] as const)),
      ).values(),
    ],
    ...(records.size === 0 ? {} : { context: { version: 1, records: [...records.values()] } }),
  };
}

/**
 * The asked messages as few long ones, in queue order. A message that has to stay on its own, such
 * as a command or one for another model, keeps its place, and a full message begins the next.
 */
export function planQueueJoin(
  projection: Projection,
  asked: ReadonlySet<OrchestrationV2Run["id"]>,
): ReadonlyArray<JoinedRuns> {
  const messages = new Map(projection.messages.map((message) => [message.id, message]));
  const joined: Array<JoinedRuns> = [];
  let parts: Array<{ run: OrchestrationV2Run; message: OrchestrationV2ConversationMessage }> = [];
  let chars = 0;
  let recordChars = 0;
  const close = () => {
    const [first, ...others] = parts;
    if (first !== undefined && others.length > 0)
      joined.push({
        ...first,
        content: joinContent(parts.map(({ message }) => message)),
        others: others.map(({ run }) => run),
      });
    parts = [];
    chars = 0;
    recordChars = 0;
  };
  for (const run of queuedRunsInDeliveryOrder(projection)) {
    const message = messages.get(run.userMessageId);
    if (message === undefined || !asked.has(run.id) || !canJoin(run, message)) {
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
  return joined;
}

/** The joined messages back behind the one that carried them. Returns changed runs. */
export function splitQueuedRun(
  runs: ReadonlyArray<OrchestrationV2Run>,
  carrier: OrchestrationV2Run,
  joined: ReadonlyArray<OrchestrationV2Run>,
): ReadonlyArray<OrchestrationV2Run> {
  const changed = new Map<OrchestrationV2Run["id"], OrchestrationV2Run>();
  const current = runs.filter((run) => !joined.some(({ id }) => id === run.id));
  let next = current
    .filter((run) => run.status === "queued" && run.id !== carrier.id)
    .toSorted((a, b) => (a.queuePosition ?? a.ordinal) - (b.queuePosition ?? b.ordinal))
    .find((run) => (run.queuePosition ?? run.ordinal) > (carrier.queuePosition ?? carrier.ordinal));
  for (const run of joined.toReversed()) {
    const back: OrchestrationV2Run = {
      ...run,
      status: "queued",
      completedAt: null,
      queuePosition: null,
      queueHeld: carrier.queueHeld === true,
      ...(carrier.queueHeldReason === undefined
        ? {}
        : { queueHeldReason: carrier.queueHeldReason }),
    };
    current.push(back);
    changed.set(back.id, back);
    for (const moved of moveQueuedRun(current, back, next)) {
      changed.set(moved.id, moved);
      current[current.findIndex(({ id }) => id === moved.id)] = moved;
    }
    next = current.find((entry) => entry.id === back.id);
  }
  return [...changed.values()];
}
