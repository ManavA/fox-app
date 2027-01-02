import { latestExecutedRun } from "@t3tools/shared/orchestrationV2ThreadError";
import { CommandId, MessageId, type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";

import * as ThreadManagementService from "./ThreadManagementService.ts";

/** A new message, Archive or Settle since the failure ends the waiting. */
export const continueAfterOutage = Effect.fn("ProviderOutageRetry.continueAfterOutage")(function* (
  threadId: ThreadId,
  sourceRunId: RunId,
) {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const { thread, runs, runtimeRequests } = yield* threads.getThreadRecords(threadId, [
    "runs",
    "runtimeRequests",
  ]);
  const source = latestExecutedRun(runs);
  if (
    source?.id !== sourceRunId ||
    thread.providerInstanceId !== source.providerInstanceId ||
    thread.archivedAt !== null ||
    thread.deletedAt !== null ||
    thread.settledOverride === "settled" ||
    runtimeRequests.some(({ status }) => status === "pending")
  )
    return;
  const identity = `outage-retry:${sourceRunId}`;
  yield* threads.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make(identity),
    messageId: MessageId.make(identity),
    threadId,
    manualContinuationOfRunId: sourceRunId,
    modelSelection: source.modelSelection,
    text: "",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "agent",
    creationSource: "server",
  });
  if (runs.some((run) => run.status === "queued" && run.queueHeldReason === "failed")) {
    yield* threads.dispatch({
      type: "queue.resume",
      commandId: CommandId.make(`${identity}:queue`),
      threadId,
    });
  }
});
