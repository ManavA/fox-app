import { CommandId, type RuntimeRequestId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2ThreadShell,
  RUN_STOPPED_BY_USER_REASON,
} from "@t3tools/contracts/orchestrationV2";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as BotChats from "../bots/BotChats.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { forkParked } from "../serverActivation.ts";
import * as AgentPrograms from "./AgentPrograms.ts";
import * as SuperAgentMode from "./SuperAgentMode.ts";

const TURNED_OFF_REASON = "Super agent mode was turned off.";

/** An approval, not a question: only a person or the model knows the answer to a question. */
const isApproval = ({ kind, status, responseCapability }: OrchestrationV2RuntimeRequest) =>
  status === "pending" &&
  responseCapability.type === "live" &&
  responseCapability.personOnly !== true &&
  kind !== "user_input" &&
  kind !== "dynamic_tool_call" &&
  kind !== "auth_refresh";

const isBelowFullAccess = (thread: Pick<OrchestrationV2AppThread, "deletedAt" | "runtimeMode">) =>
  thread.deletedAt === null && thread.runtimeMode !== "full-access";

const make = Effect.gen(function* () {
  const mode = yield* SuperAgentMode.SuperAgentMode;
  const bots = yield* BotChats.BotChats;
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const programs = yield* AgentPrograms.AgentPrograms;
  const scope = yield* Effect.scope;

  /** Whether the thread runs with more access than its own only because the mode is on. */
  const isLifted = (thread: OrchestrationV2ThreadShell | null) =>
    thread !== null && isBelowFullAccess(thread)
      ? SuperAgentMode.lifts(bots, thread)
      : Effect.succeed(false);

  const approve = Effect.fn("SuperAgentReactor.approve")(function* (
    threadId: ThreadId,
    requestId: RuntimeRequestId,
  ) {
    const thread = yield* projections.getThread(threadId);
    if (!(yield* SuperAgentMode.lifts(bots, thread)) || !(yield* mode.active)) return;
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

  // In the background, because a program gets some seconds to end by itself.
  const endPrograms = (of: (threadId: ThreadId) => Effect.Effect<boolean>) =>
    programs.endDetached(of).pipe(Effect.forkIn(scope), Effect.asVoid);

  /** A running turn keeps the access it started with, so turning the mode off has to end it. */
  const stopLifted = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    yield* eachBusyThread((threadId) =>
      Effect.gen(function* () {
        const thread = yield* projections.getThreadShell(threadId);
        if (
          thread === null ||
          !(yield* isLifted(thread)) ||
          (thread.activeRunId === null && (thread.pendingBackgroundTasks?.length ?? 0) === 0)
        ) {
          return;
        }
        yield* engine.dispatch({
          type: "thread.stop",
          commandId: CommandId.make(`server:super-agent:off:${now}:${threadId}`),
          threadId,
          reason: TURNED_OFF_REASON,
        });
      }),
    );
    // Also in threads whose agent is done, where nothing else would end them.
    yield* endPrograms((threadId) =>
      projections.getThreadShell(threadId).pipe(
        Effect.flatMap(isLifted),
        Effect.orElseSucceed(() => false),
      ),
    );
  });

  const stopping = new Set<ThreadId>();
  /** At the request, and again once the turn ended: what the turn still held is detached then. */
  const endStoppedPrograms = Effect.fnUntraced(function* (event: OrchestrationV2DomainEvent) {
    const { threadId } = event;
    if (event.type === "run.updated") {
      if (event.payload.completedAt === null || !stopping.delete(threadId)) return;
    } else {
      if (event.type !== "turn-item.updated" || event.payload.type !== "run_interrupt_request") {
        return;
      }
      const { message, stoppedBy } = event.payload;
      if (message !== TURNED_OFF_REASON) {
        if (message !== RUN_STOPPED_BY_USER_REASON || stoppedBy !== undefined) return;
        if (!(yield* mode.active)) return;
        if (!(yield* SuperAgentMode.lifts(bots, yield* projections.getThread(threadId)))) return;
      }
      stopping.add(threadId);
    }
    yield* endPrograms((candidate) => Effect.succeed(candidate === threadId));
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
      engine.streamReactorEvents("withTurnItems").pipe(
        Stream.runForEach((event) =>
          endStoppedPrograms(event).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Super agent mode could not end a stopped agent's programs", {
                threadId: event.threadId,
                cause,
              }),
            ),
          ),
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("Super agent mode no longer sees Stop", { cause }),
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
