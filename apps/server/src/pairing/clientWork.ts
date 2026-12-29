import { CommandId, type MessageId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Command,
  OrchestrationV2LinkOrigin,
} from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";

import { LinkedWork, WorkOrigin } from "../auth/WorkOrigin.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";

export const ENDED_REASON = "The computer that started this may no longer work here.";

/** Stops the turn that a message started, wherever it is by now. */
export const stopRunOf = Effect.fn("clientWork.stopRunOf")(
  function* ({
    threadId,
    messageId,
  }: {
    readonly threadId: ThreadId;
    readonly messageId: MessageId;
  }) {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const { thread, runs } = yield* threads.getThreadRecords(threadId, ["runs"], {
      runForMessageId: messageId,
    });
    const run = runs[0];
    if (run === undefined) return;
    yield* threads.interruptThread({
      projectId: thread.projectId,
      threadId,
      runId: run.id,
      commandId: CommandId.make(`server:work-ended:${run.id}`),
      reason: ENDED_REASON,
    });
  },
  Effect.ignoreCause({ log: true }),
);

/** Marks a moved chat that the person here took over as theirs, once they write in it. */
const markWritten = Effect.fn("clientWork.markWritten")(
  function* (threadId: ThreadId) {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const origin = (yield* threads.getThreadShell(threadId))?.linkOrigin;
    if (origin?.adopted !== true || origin.writtenHere === true) return;
    yield* threads.dispatch({
      type: "thread.link-origin.adopt",
      commandId: CommandId.make(`server:written-here:${threadId}`),
      threadId,
      written: true,
    });
  },
  Effect.ignoreCause({ log: true }),
);

/** Runs an app's command for whoever let that app in: a paired computer, or the person here. */
export const dispatchFor = <A, E, R>(
  origin: OrchestrationV2LinkOrigin | undefined,
  command: OrchestrationV2Command,
  dispatch: Effect.Effect<A, E, R>,
) => {
  if (origin === undefined) {
    return command.type === "message.dispatch"
      ? dispatch.pipe(Effect.tap(() => markWritten(command.threadId)))
      : dispatch;
  }
  const asked = Effect.provideService(dispatch, WorkOrigin, origin);
  if (command.type !== "message.dispatch") return asked;
  // The access can end between the sign-in check and the send.
  return asked.pipe(
    Effect.onExit(() =>
      Effect.flatMap(LinkedWork, ({ mayRun }) => mayRun(origin)).pipe(
        Effect.flatMap((allowed) => (allowed ? Effect.void : stopRunOf(command))),
      ),
    ),
  );
};
