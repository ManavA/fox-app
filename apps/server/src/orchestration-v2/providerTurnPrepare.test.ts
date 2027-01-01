import { assert, it } from "@effect/vitest";
import { CommandId, EventId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderAdapterProtocolError } from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import {
  type CapturedTurn,
  makeCapturingCodexAdapter,
} from "../../testkit/CapturingCodexAdapter.ts";
import { makeThread } from "../../testkit/PersistenceFixtures.ts";
import { enabledInstanceSettings } from "../../testkit/ProviderReplayHarness.ts";
import { makeScheduledTaskServiceLayer } from "../../testkit/ScheduledTaskHarness.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { builtInAgentMatrix, matrixInstanceId } from "./BuiltInAgentMatrix.testkit.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

const threadId = ThreadId.make("thread:prepare");
const projectId = ProjectId.make("project:prepare");
const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
} as const;

it.effect.each([{ prepare: "works" }, { prepare: "fails" }])(
  "prepares the agent once with the turn's message before the turn, also when it $prepare",
  ({ prepare }) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const prepared: Array<{ readonly text: string; readonly turnsBefore: number }> = [];
      const layer = makeScheduledTaskServiceLayer({
        sql,
        adapters: [
          makeCapturingCodexAdapter(turns, {
            response: "ok",
            modelSelection,
            prepareTurn: (input) =>
              Ref.get(turns).pipe(
                Effect.tap((before) =>
                  Effect.sync(() =>
                    prepared.push({ text: input.message.text, turnsBefore: before.length }),
                  ),
                ),
                Effect.andThen(
                  prepare === "works"
                    ? Effect.void
                    : Effect.fail(
                        new ProviderAdapterProtocolError({
                          driver: ProviderDriverKind.make("codex"),
                          detail: "no process",
                        }),
                      ),
                ),
              ),
          }),
        ],
      });

      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const threads = yield* ThreadManagementService.ThreadManagementService;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const now = yield* DateTime.now;
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("seed:prepare"),
              type: "thread.created",
              threadId,
              occurredAt: now,
              payload: makeThread(threadId, now, { projectId }),
            },
          ],
        });
        yield* threads.sendToThread({
          commandId: CommandId.make("command:prepare"),
          projectId,
          threadId,
          messageId: MessageId.make("message:prepare"),
          text: "Look around",
          attachments: [],
          modelSelection,
          createdBy: "user",
          creationSource: "web",
          mode: "auto",
        });
        yield* worker.drain();

        assert.deepEqual(prepared, [{ text: "Look around", turnsBefore: 0 }]);
        assert.deepEqual(
          (yield* Ref.get(turns)).map((turn) => turn.text),
          ["Look around"],
        );
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect.each(builtInAgentMatrix)(
  "sends the selected model and options and stops the fake $driver $variant adapter",
  (row) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const prepared: Array<ModelSelection> = [];
      const instanceId = matrixInstanceId(row);
      const driver = ProviderDriverKind.make(row.driver);
      const selection = {
        instanceId,
        model: "selected-model",
        options: [
          { id: "reasoningEffort", value: "high" },
          { id: "serviceTier", value: "fast" },
        ],
      } satisfies ModelSelection;
      const layer = makeScheduledTaskServiceLayer({
        sql,
        settings: enabledInstanceSettings({ driver, modelSelection: selection }),
        adapters: [
          makeCapturingCodexAdapter(turns, {
            response: "ok",
            instanceId,
            driver,
            holdTurn: Effect.never,
            modelSelection: selection,
            prepareTurn: (input) => Effect.sync(() => void prepared.push(input.modelSelection)),
          }),
        ],
      });
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const threads = yield* ThreadManagementService.ThreadManagementService;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const now = yield* DateTime.now;
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("seed:prepare-selection"),
              type: "thread.created",
              threadId,
              occurredAt: now,
              payload: makeThread(threadId, now, {
                projectId,
                providerInstanceId: instanceId,
                modelSelection: { instanceId, model: "previous-model" },
              }),
            },
          ],
        });
        yield* threads.sendToThread({
          commandId: CommandId.make("command:prepare-selection"),
          projectId,
          threadId,
          messageId: MessageId.make("message:prepare-selection"),
          text: "Use the selected settings",
          attachments: [],
          modelSelection: selection,
          createdBy: "user",
          creationSource: "web",
          mode: "auto",
        });
        yield* worker.drain();

        assert.deepEqual(prepared, [selection]);
        assert.lengthOf(yield* Ref.get(turns), 1);
        const providerTurns = threads.streamStoredEventsFrom({
          threadId,
          afterSequence: 0,
          eventType: "provider-turn.updated",
        });
        const running = yield* providerTurns.pipe(
          Stream.filter(
            ({ event }) =>
              event.type === "provider-turn.updated" && event.payload.status === "running",
          ),
          Stream.runHead,
        );
        const runningEvent = Option.getOrThrow(running).event;
        assert(runningEvent.type === "provider-turn.updated");
        yield* threads.interruptThread({
          projectId,
          commandId: CommandId.make("command:stop-selection"),
          threadId,
        });
        yield* worker.drain();
        const stopped = yield* providerTurns.pipe(
          Stream.filter(
            ({ event }) =>
              event.type === "provider-turn.updated" && event.payload.status === "interrupted",
          ),
          Stream.runHead,
        );
        const stoppedEvent = Option.getOrThrow(stopped).event;
        assert(stoppedEvent.type === "provider-turn.updated");
        assert.equal(stoppedEvent.payload.id, runningEvent.payload.id);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
