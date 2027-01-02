import { latestExecutedRun } from "@t3tools/shared/orchestrationV2ThreadError";
import { CommandId, MessageId, type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";

import { awaitsOutageRetry } from "./providerOutage.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

/** A new message, Stop, Archive or Settle since the failure ends the waiting. */
export const continueAfterOutage = Effect.fn("ProviderOutageRetry.continueAfterOutage")(function* (
  threadId: ThreadId,
  sourceRunId: RunId,
) {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const { thread, runs, runtimeRequests, turnItems } = yield* threads.getThreadRecords(
    threadId,
    ["runs", "runtimeRequests", "turnItems"],
    { turnItemTypes: ["error", "run_interrupt_request"] },
  );
  if (
    latestExecutedRun(runs)?.id !== sourceRunId ||
    !awaitsOutageRetry({ thread, runs, turnItems }) ||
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
