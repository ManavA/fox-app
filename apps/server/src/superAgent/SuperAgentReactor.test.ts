import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import {
  makeProviderSession,
  makeRun,
  runEvent,
  TEST_MODEL_SELECTION,
  TEST_PROVIDER_DRIVER,
  TEST_PROVIDER_INSTANCE_ID,
} from "../../testkit/PersistenceFixtures.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as AgentPrograms from "./AgentPrograms.ts";
import { controllable } from "./SuperAgentMode.testkit.ts";
import * as SuperAgentReactor from "./SuperAgentReactor.ts";

const adapter = {
  instanceId: TEST_PROVIDER_INSTANCE_ID,
  driver: TEST_PROVIDER_DRIVER,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("no provider process here"),
} as ProviderAdapter.ProviderAdapter["Service"];

type Accepts = Parameters<AgentPrograms.AgentProgramsShape["endDetached"]>[0];

const setup = (on: boolean, sweeps?: Queue.Queue<Accepts>) => {
  const mode = controllable(on);
  const layerDatabase = SqlitePersistence.layerMemory;
  const layer = SuperAgentReactor.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        mode.layer,
        Layer.succeed(AgentPrograms.AgentPrograms, {
          endDetached: (of) =>
            sweeps === undefined ? Effect.void : Effect.asVoid(Queue.offer(sweeps, of)),
        }),
        ProjectionStore.layer.pipe(
          Layer.provide(NodeCrypto.layerDigest),
          Layer.provide(layerDatabase),
        ),
        ProviderReplayHarness.layerWithRegistry(
          { name: "super-agent-reactor" },
          ProviderAdapterRegistry.layerFromAdapters([adapter]),
          { databaseLayer: layerDatabase, runEffectWorker: false },
        ),
      ),
    ),
  );
  return { mode, layer };
};

const runningThread = Effect.fnUntraced(function* (
  name: string,
  runtimeMode: RuntimeMode,
  requests: ReadonlyArray<"command" | "file-change" | "user_input"> = [],
) {
  const threadId = ThreadId.make(`thread:${name}`);
  const now = yield* DateTime.now;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const events = yield* EventSink.EventSinkV2;
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`create:${name}`),
    threadId,
    projectId: ProjectId.make("project:super-agent"),
    title: name,
    modelSelection: TEST_MODEL_SELECTION,
    runtimeMode,
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  const session = makeProviderSession(ProviderSessionId.make(`session:${name}`), now);
  yield* events.write({
    events: [
      {
        id: EventId.make(`attached:${name}`),
        type: "provider-session.attached",
        threadId,
        occurredAt: now,
        payload: session,
      },
      runEvent(
        `run:${name}`,
        "run.created",
        makeRun(threadId, RunId.make(`run:${name}`), now, {
          status: "running",
          rootNodeId: NodeId.make(`root:${name}`),
          providerThreadId: ProviderThreadId.make(`provider-thread:${name}`),
        }),
      ),
      ...requests.map((kind) => ({
        id: EventId.make(`request:${name}:${kind}`),
        type: "runtime-request.updated" as const,
        threadId,
        occurredAt: now,
        payload: {
          id: RuntimeRequestId.make(`${name}:${kind}`),
          nodeId: NodeId.make(`node:${name}:${kind}`),
          providerTurnId: null,
          nativeRequestRef: null,
          kind,
          status: "pending" as const,
          responseCapability: {
            type: "live" as const,
            providerSessionId: session.id,
            // As from a Claude Code whose settings forbid running without approvals.
            ...(kind === "file-change" ? { personOnly: true } : {}),
          },
          createdAt: now,
          resolvedAt: null,
        },
      })),
    ],
  });
  return threadId;
});

const until = Effect.fnUntraced(function* (
  wanted: (event: OrchestrationV2DomainEvent) => boolean,
  seen: (event: OrchestrationV2DomainEvent) => Effect.Effect<void> = () => Effect.void,
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  return yield* orchestrator
    .streamDomainEventsFrom(0)
    .pipe(Stream.tap(seen), Stream.filter(wanted), Stream.take(1), Stream.runDrain);
});

const isStopRequest = (event: OrchestrationV2DomainEvent) =>
  event.type === "turn-item.updated" && event.payload.type === "run_interrupt_request";

const answered = (threadId: ThreadId) =>
  until(
    (event) =>
      event.threadId === threadId &&
      event.type === "runtime-request.updated" &&
      event.payload.status !== "pending",
  );

const requestsOf = Effect.fnUntraced(function* (threadId: ThreadId) {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const { runtimeRequests } = yield* projections.getThreadRecords(threadId, ["runtimeRequests"]);
  return Object.fromEntries(
    runtimeRequests.map(({ kind, status, decision }) => [kind, decision ?? status]),
  );
});

it.live(
  "answers approvals for the person, the waiting ones too, but no questions and nothing an agent's own settings leave to a person",
  () => {
    const { mode, layer } = setup(false);
    return Effect.gen(function* () {
      yield* mode.observed;
      const waiting = yield* runningThread("waiting", "approval-required", [
        "file-change",
        "user_input",
        "command",
      ]);
      expect(yield* requestsOf(waiting)).toEqual({
        "file-change": "pending",
        user_input: "pending",
        command: "pending",
      });
      yield* mode.set(true);
      yield* answered(waiting);
      const later = yield* runningThread("later", "auto", ["file-change", "user_input", "command"]);
      yield* answered(later);
      for (const threadId of [waiting, later]) {
        expect(yield* requestsOf(threadId)).toEqual({
          "file-change": "pending",
          user_input: "pending",
          command: "accept",
        });
      }
    }).pipe(Effect.provide(layer), Effect.scoped);
  },
);

it.live("stops what still runs with lifted access once the mode is off", () => {
  const { mode, layer } = setup(true);
  return Effect.gen(function* () {
    yield* mode.observed;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    yield* runningThread("full", "full-access");
    const lifted = yield* runningThread("lifted", "approval-required");
    yield* mode.set(false);
    const stopped = yield* Ref.make<ReadonlyArray<ThreadId>>([]);
    yield* until(
      (event) => event.threadId === lifted && isStopRequest(event),
      (event) =>
        isStopRequest(event)
          ? Ref.update(stopped, (threads) => [...threads, event.threadId])
          : Effect.void,
    );
    // The thread with Full access of its own is older, so its turn to be stopped came first.
    expect(yield* Ref.get(stopped)).toEqual([lifted]);
    expect((yield* projections.getThreadShell(lifted))?.runtimeMode).toBe("approval-required");
  }).pipe(Effect.provide(layer), Effect.scoped);
});

/** Of `threads`, those whose programs the next sweep ends. */
const nextSweep = Effect.fnUntraced(function* (
  sweeps: Queue.Queue<Accepts>,
  threads: ReadonlyArray<ThreadId>,
) {
  return yield* Effect.filter(threads, yield* Queue.take(sweeps));
});

const stop = Effect.fnUntraced(function* (threadId: ThreadId, stoppedBy?: ThreadId) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  yield* orchestrator.dispatch({
    type: "thread.stop",
    commandId: CommandId.make(`stop:${threadId}`),
    threadId,
    ...(stoppedBy === undefined ? {} : { stoppedBy: { threadId: stoppedBy } }),
  });
});

it.live("ends what a stopped agent detached, at Stop and again when its turn has ended", () =>
  Effect.gen(function* () {
    const sweeps = yield* Queue.unbounded<Accepts>();
    const { mode, layer } = setup(true, sweeps);
    yield* Effect.gen(function* () {
      yield* mode.observed;
      const byAgent = yield* runningThread("by-agent", "full-access");
      const stopped = yield* runningThread("stopped", "full-access");
      const other = yield* runningThread("other", "approval-required");
      yield* stop(byAgent, other);
      yield* stop(stopped);
      const threads = [byAgent, stopped, other];
      expect(yield* nextSweep(sweeps, threads)).toEqual([stopped]);
      const events = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      yield* events.write({
        events: [byAgent, stopped].map((threadId) =>
          runEvent(
            `ended:${threadId}`,
            "run.updated",
            makeRun(threadId, RunId.make(threadId.replace("thread:", "run:")), now, {
              status: "interrupted",
              completedAt: now,
            }),
          ),
        ),
      });
      expect(yield* nextSweep(sweeps, threads)).toEqual([stopped]);
    }).pipe(Effect.provide(layer), Effect.scoped);
  }),
);

it.live("ends what agents with lifted access detached once the mode is off, and no more", () =>
  Effect.gen(function* () {
    const sweeps = yield* Queue.unbounded<Accepts>();
    const { mode, layer } = setup(false, sweeps);
    yield* Effect.gen(function* () {
      yield* mode.observed;
      const full = yield* runningThread("full", "full-access");
      const lifted = yield* runningThread("lifted", "approval-required");
      yield* stop(full);
      yield* mode.set(true);
      yield* mode.set(false);
      expect(yield* nextSweep(sweeps, [full, lifted, ThreadId.make("thread:unknown")])).toEqual([
        lifted,
      ]);
    }).pipe(Effect.provide(layer), Effect.scoped);
  }),
);
