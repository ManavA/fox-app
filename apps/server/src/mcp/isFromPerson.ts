import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";

/** Text from a web page, a file or another agent is no request of the person and starts nothing. */
export const isFromPerson = Effect.fnUntraced(function* (threadId: ThreadId, runId: RunId | null) {
  if (runId === null) return false;
  const threads = yield* ThreadManagement.ThreadManagementService;
  return yield* Effect.gen(function* () {
    const { runs } = yield* threads.getThreadRecords(threadId, ["runs"], { runIds: [runId] });
    const asked = runs.find(({ id }) => id === runId)?.userMessageId;
    if (asked === undefined) return false;
    const message = (yield* threads.getMessagesById(threadId, [asked])).get(asked);
    return message?.createdBy === "user" && message.scheduledTaskId === undefined;
  }).pipe(Effect.orElseSucceed(() => false));
});
