import { CommandId } from "@t3tools/contracts/baseSchemas";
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
    yield* workers.ended.pipe(
      Stream.runForEach(({ sessionId, work }) =>
        Effect.gen(function* () {
          yield* schedules.endLinked(sessionId).pipe(Effect.ignoreCause({ log: true }));
          const now = yield* Clock.currentTimeMillis;
          const running = yield* threads.getShellSnapshot({ activityCandidatesOnly: true });
          yield* Effect.forEach(
            running.threads.filter(
              ({ linkOrigin }) =>
                linkOrigin?.sessionId === sessionId &&
                !isOwnWork(linkOrigin) &&
                (work === "all" || linkOrigin.access === "full-access"),
            ),
            ({ id, projectId }) =>
              threads
                .interruptThread({
                  projectId,
                  threadId: id,
                  commandId: CommandId.make(`server:pair-ended:${sessionId}:${id}:${now}`),
                  reason: ENDED_REASON,
                })
                .pipe(Effect.ignoreCause({ log: true })),
            { discard: true },
          );
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Work of a paired computer could not be stopped", { cause }),
          ),
        ),
      ),
      Effect.forkScoped,
    );
  }),
);
