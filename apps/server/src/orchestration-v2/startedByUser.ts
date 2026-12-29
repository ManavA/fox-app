import type { MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import {
  isFromLead,
  messageReceiver,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";

import type * as ProjectionStore from "./ProjectionStore.ts";

/** Whether the user's own message led to `run`, directly or through the results it waited for. */
export const startedByUser = Effect.fnUntraced(function* (
  projectionStore: ProjectionStore.ProjectionStoreV2["Service"],
  thread: OrchestrationV2AppThread,
  run: OrchestrationV2Run,
) {
  let current: OrchestrationV2Run | undefined = run;
  while (current !== undefined) {
    const userMessageId: MessageId = current.userMessageId;
    const message: OrchestrationV2ConversationMessage | undefined =
      (yield* projectionStore.getMessagesById(thread.id, [userMessageId])).get(userMessageId);
    if (message === undefined || message.scheduledTaskId !== undefined) return false;
    if (message.createdBy === "user") return message.context?.guest === undefined;
    if (message.delegatedCompletion === undefined) {
      return thread.lineage.startedByUser === true && isFromLead(message, messageReceiver(thread));
    }
    const parentRunId: RunId = message.delegatedCompletion.parentRunId;
    current = (yield* projectionStore.getThreadRecords(thread.id, ["runs"], {
      runIds: [parentRunId],
    })).runs.find(({ id }) => id === parentRunId);
  }
  return false;
});
