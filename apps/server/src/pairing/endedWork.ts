import {
  type AuthSessionId,
  CommandId,
  type ProjectId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2LinkOrigin } from "@t3tools/contracts/orchestrationV2";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { isOwnWork } from "../auth/WorkOrigin.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import { ENDED_REASON } from "./clientWork.ts";
import * as PairedWorkers from "./PairedWorkers.ts";

/** Stops what a computer started or scheduled here once it may no longer start work. */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const workers = yield* PairedWorkers.PairedWorkers;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const schedules = yield* ScheduledTaskService.ScheduledTaskService;

    /** The turns in a chat of someone else that hold a message from that computer. */
    const turnsIn = Effect.fnUntraced(function* (
      threadId: ThreadId,
      isEnded: (origin: OrchestrationV2LinkOrigin | undefined) => boolean,
    ) {
      const { runs } = yield* threads.getThreadRecords(threadId, ["runs"], {
        runStatuses: [...ThreadManagementService.ACTIVE_RUN_STATUSES, "queued"],
      });
      if (runs.length === 0) return [];
      const { messages } = yield* threads.getThreadRecords(threadId, ["messages"], {
        messageRunIds: runs.map(({ id }) => id),
        messageRoles: ["user"],
      });
      const asked = new Set(
        messages.flatMap(({ runId, linkOrigin }) => (isEnded(linkOrigin) ? [runId] : [])),
      );
      // Those that wait go first, or one would start when the running one stops.
      return runs
        .filter(({ id }) => asked.has(id))
        .toSorted((left, right) => right.ordinal - left.ordinal)
        .map(({ id }) => id);
    });

    const stopWork = Effect.fnUntraced(function* (sessionId: AuthSessionId, all: boolean) {
      const now = yield* Clock.currentTimeMillis;
      const isEnded = (origin: OrchestrationV2LinkOrigin | undefined) =>
        origin?.sessionId === sessionId &&
        !isOwnWork(origin) &&
        (all || origin.access === "full-access");
      const stop = (threadId: ThreadId, projectId: ProjectId, runId?: RunId) =>
        threads
          .interruptThread({
            projectId,
            threadId,
            ...(runId === undefined ? {} : { runId }),
            commandId: CommandId.make(`server:pair-ended:${sessionId}:${runId ?? threadId}:${now}`),
            reason: ENDED_REASON,
          })
          .pipe(Effect.ignoreCause({ log: true }));
      const running = yield* threads.getShellSnapshot({ activityCandidatesOnly: true });
      yield* Effect.forEach(
        running.threads,
        ({ id, projectId, linkOrigin }) =>
          isEnded(linkOrigin)
            ? stop(id, projectId)
            : turnsIn(id, isEnded).pipe(
                Effect.flatMap(Effect.forEach((runId) => stop(id, projectId, runId))),
                Effect.ignoreCause({ log: true }),
              ),
        { discard: true },
      );
    });

    yield* workers.ended.pipe(
      Stream.runForEach(({ sessionId, work }) =>
        schedules.endLinked(sessionId).pipe(
          Effect.ignoreCause({ log: true }),
          Effect.andThen(stopWork(sessionId, work === "all")),
          Effect.catchCause((cause) =>
            Effect.logWarning("Work of a paired computer could not be stopped", { cause }),
          ),
        ),
      ),
      Effect.forkScoped,
    );
  }),
);
