import { CommandId, type RuntimeRequestId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2RuntimeRequest } from "@t3tools/contracts/orchestrationV2";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { forkParked } from "../serverActivation.ts";
import * as SuperAgentMode from "./SuperAgentMode.ts";

/** An approval, not a question: only a person or the model knows the answer to a question. */
const isApproval = ({ kind, status, responseCapability }: OrchestrationV2RuntimeRequest) =>
  status === "pending" &&
  responseCapability.type === "live" &&
  responseCapability.personOnly !== true &&
  kind !== "user_input" &&
  kind !== "dynamic_tool_call" &&
  kind !== "auth_refresh";

const make = Effect.gen(function* () {
  const mode = yield* SuperAgentMode.SuperAgentMode;
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;

  const approve = Effect.fn("SuperAgentReactor.approve")(function* (
    threadId: ThreadId,
    requestId: RuntimeRequestId,
  ) {
    const thread = yield* projections.getThread(threadId);
    if (!SuperAgentMode.covers(thread) || !(yield* mode.active)) return;
    yield* engine.dispatch({
      type: "runtime-request.respond",
      commandId: CommandId.make(`server:super-agent:approve:${requestId}`),
      threadId,
      requestId,
      decision: "accept",
      createdBy: "system",
      creationSource: "server",
    });
  });

  const busyThreadIds = projections.getRecoveryThreadIds("runtime");
  const eachBusyThread = <E>(use: (threadId: ThreadId) => Effect.Effect<void, E>) =>
    busyThreadIds.pipe(
      Effect.flatMap(
        Effect.forEach(
          (threadId) =>
            use(threadId).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("Super agent mode could not reach a thread", { threadId, cause }),
              ),
            ),
          { discard: true },
        ),
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("Super agent mode could not list the running threads", { cause }),
      ),
    );

  const approveWaiting = eachBusyThread((threadId) =>
    Effect.gen(function* () {
      const { runtimeRequests } = yield* projections.getThreadRecords(threadId, [
        "runtimeRequests",
      ]);
      for (const request of runtimeRequests) {
        if (isApproval(request)) yield* approve(threadId, request.id);
      }
    }),
  );

  /** A running turn keeps the access it started with, so turning the mode off has to end it. */
  const stopLifted = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    yield* eachBusyThread((threadId) =>
      Effect.gen(function* () {
        const thread = yield* projections.getThreadShell(threadId);
        if (
          thread === null ||
          thread.deletedAt !== null ||
          thread.runtimeMode === "full-access" ||
          !SuperAgentMode.covers(thread) ||
          (thread.activeRunId === null && (thread.pendingBackgroundTasks?.length ?? 0) === 0)
        ) {
          return;
        }
        yield* engine.dispatch({
          type: "thread.stop",
          commandId: CommandId.make(`server:super-agent:off:${now}:${threadId}`),
          threadId,
          reason: "Super agent mode was turned off.",
        });
      }),
    );
  });

  return Effect.gen(function* () {
    yield* forkParked(
      engine.streamReactorEvents("lifecycle").pipe(
        Stream.runForEach((event) =>
          event.type === "runtime-request.updated" && isApproval(event.payload)
            ? approve(event.threadId, event.payload.id).pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("Super agent mode could not approve a request", {
                    threadId: event.threadId,
                    cause,
                  }),
                ),
              )
            : Effect.void,
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("Super agent mode no longer sees approval requests", { cause }),
        ),
      ),
    );
    yield* forkParked(
      mode.values.pipe(
        Stream.zipWithPrevious,
        Stream.runForEach(([before, on]) =>
          on ? approveWaiting : before._tag === "Some" ? stopLifted : Effect.void,
        ),
      ),
    );
  });
});

export const layer = Layer.effectDiscard(Effect.flatten(make));
