import { assert, it } from "@effect/vitest";
import { CommandId, EventId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ProviderAdapterProtocolError } from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";

import {
  type CapturedTurn,
  makeCapturingCodexAdapter,
} from "../../testkit/CapturingCodexAdapter.ts";
import { makeThread } from "../../testkit/PersistenceFixtures.ts";
import { makeScheduledTaskServiceLayer } from "../../testkit/ScheduledTaskHarness.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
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
