import { CommandId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as EventSink from "./EventSink.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

type SystemNotice = Extract<OrchestrationV2TurnItem, { readonly type: "system_notice" }>;

interface RunNotice extends Pick<
  SystemNotice,
  "title" | "message" | "level" | "mcpSignIn" | "turnOn"
> {
  /** Names the notice: a run shows each signal once. */
  readonly signal: string;
}

/** Writes notices of the server's own into a thread's active run. False when none is active. */
export const make = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const eventSink = yield* EventSink.EventSinkV2;
  const ids = yield* IdAllocator.IdAllocatorV2;
  return Effect.fn("RunNotices.write")(function* (
    threadId: ThreadId,
    { signal, ...notice }: RunNotice,
  ) {
    const records = yield* projections.getThreadRecords(threadId, ["runs"]);
    const run = records.runs.findLast(
      (candidate) =>
        (candidate.status === "running" || candidate.status === "waiting") &&
        candidate.providerThreadId !== null,
    );
    if (run === undefined) return false;
    const now = yield* DateTime.now;
    const commandId = CommandId.make(`command:run-notice:${run.id}:${signal}`);
    yield* eventSink.write({
      events: [
        {
          id: yield* ids.allocate.event({ threadId, commandId }),
          type: "turn-item.updated",
          threadId,
          runId: run.id,
          ...(run.rootNodeId === null ? {} : { nodeId: run.rootNodeId }),
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: {
            id: ids.derive.runSignalTurnItem({ runId: run.id, signal }),
            threadId,
            runId: run.id,
            nodeId: run.rootNodeId,
            providerThreadId: run.providerThreadId,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            // EventSink allocates the real position.
            ordinal: 0,
            status: "completed",
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            type: "system_notice",
            ...notice,
          },
        },
      ],
    });
    return true;
  });
});
