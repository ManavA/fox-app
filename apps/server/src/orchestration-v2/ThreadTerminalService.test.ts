import { AgentSessionScanner } from "../project/AgentSessionScanner.ts";
import { CheckpointServiceV2 } from "./CheckpointService.ts";
import type { ImportedHistoryEntry } from "./importedHistory.ts";
import { assert, it } from "@effect/vitest";
import { EventId, ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  AGENT_TERMINAL_ID,
  TerminalProgramBusyError,
  ThreadTerminalUnavailableError,
} from "@t3tools/contracts/terminal";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";

import * as SqlClient from "effect/sql/SqlClient";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { makeThread, threadCreatedEvent } from "../../testkit/PersistenceFixtures.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as ThreadTerminalService from "./ThreadTerminalService.ts";
import { ThreadsInTerminal } from "./ThreadsInTerminal.ts";

const threadId = ThreadId.make("thread-terminal");
const instanceId = ProviderInstanceId.make("claudeAgent");

interface Scenario {
  readonly runStatus?: string;
  readonly noRuns?: boolean;
  readonly rollback?: string;
  readonly release?: "released" | "turn-running" | "background-work";
  readonly maxRuntimeMode?: string;
  readonly secretEnvironment?: boolean;
  readonly unsupported?: boolean;
  readonly nativeBusy?: boolean;
  readonly history?: ReadonlyArray<ImportedHistoryEntry>;
  readonly failWrite?: () => boolean;
  readonly readStarted?: Deferred.Deferred<void>;
  readonly write?: EventSink.EventSinkV2["Service"]["write"];
  readonly scan?: () => ReadonlyArray<ImportedHistoryEntry> | null;
  readonly terminalStatus?: "running" | "error";
}

const setup = Effect.fn("ThreadTerminalService.test.setup")(function* (scenario: Scenario = {}) {
  const sql = yield* SqlClient.SqlClient;
  const held = new Set<ThreadId>();
  const log: Array<string> = [];
  const payloads: Array<Record<string, unknown>> = [];
  const commands: Array<TerminalManager.TerminalCommand> = [];
  const partial = <I, S>(tag: { readonly of: (service: S) => S } & I, service: unknown) =>
    tag.of(service as S);

  const context = Layer.mergeAll(
    Layer.succeed(ThreadsInTerminal, held),
    Layer.succeed(
      AgentSessionScanner,
      partial(AgentSessionScanner, {
        readNativeHistory: () =>
          scenario.readStarted
            ? Deferred.succeed(scenario.readStarted, undefined).pipe(Effect.andThen(Effect.never))
            : Effect.sync(() => (scenario.scan ? scenario.scan() : (scenario.history ?? []))),
      }),
    ),
    Layer.succeed(
      CheckpointServiceV2,
      partial(CheckpointServiceV2, {
        captureBaseline: () => Effect.sync(() => void log.push("baseline")),
      }),
    ),
    Layer.succeed(
      Orchestrator.OrchestratorV2,
      partial(Orchestrator.OrchestratorV2, {
        getThreadRecords: () =>
          Effect.succeed({
            thread: {
              id: threadId,
              deletedAt: null,
              worktreePath: null,
              historyOrigin: "v2",
              activeProviderThreadId: "provider-thread",
              modelSelection: { instanceId, model: "claude" },
              ...(scenario.rollback === undefined ? {} : { rollbackRequestId: "rollback" }),
            },
            runs: scenario.noRuns
              ? []
              : [{ status: scenario.runStatus ?? "completed", ordinal: 1 }],
            messages: [],
            turnItems: [],
            checkpointScopes: [{ kind: "root_run", cwd: "/workspace" }],
            runtimeRequests: [],
            providerThreads: [
              {
                id: "provider-thread",
                driver: "claudeAgent",
                providerInstanceId: instanceId,
                providerSessionId: ProviderSessionId.make("session"),
                nativeThreadRef: { nativeId: "native" },
              },
            ],
          }),
      }),
    ),
    Layer.succeed(
      EffectOutbox.EffectOutboxV2,
      partial(EffectOutbox.EffectOutboxV2, {
        listByCommandId: () => Effect.succeed([{ status: scenario.rollback }]),
      }),
    ),
    Layer.succeed(
      ProviderSessionManager.ProviderSessionManagerV2,
      partial(ProviderSessionManager.ProviderSessionManagerV2, {
        releaseIfUnused: () =>
          Effect.sync(() => {
            assert.isTrue(held.has(threadId), "the thread is claimed before its session closes");
            log.push("release");
            return scenario.release ?? "released";
          }),
      }),
    ),
    Layer.succeed(
      ProviderAdapterRegistry.ProviderAdapterRegistryV2,
      partial(ProviderAdapterRegistry.ProviderAdapterRegistryV2, {
        get: () =>
          Effect.succeed(
            scenario.unsupported
              ? {}
              : {
                  terminalCommand: () =>
                    Effect.sync(() => {
                      log.push("command");
                      return {
                        command: "/opt/claude",
                        args: ["--resume", "native"],
                        label: "Claude",
                        env: {},
                        unsetEnv: [],
                      };
                    }),
                },
          ),
      }),
    ),
    Layer.succeed(
      RuntimePolicy.RuntimePolicyV2,
      partial(RuntimePolicy.RuntimePolicyV2, {
        resolve: () =>
          Effect.succeed({ cwd: "/workspace", maxRuntimeMode: scenario.maxRuntimeMode }),
      }),
    ),
    Layer.succeed(
      ServerSettings.ServerSettingsService,
      partial(ServerSettings.ServerSettingsService, {
        getSettings: Effect.succeed({
          providerInstances: {
            [instanceId]: {
              environment: scenario.secretEnvironment ? [{ name: "KEY", value: { ref: "x" } }] : [],
            },
          },
        }),
      }),
    ),
    Layer.succeed(
      TerminalManager.TerminalManager,
      partial(TerminalManager.TerminalManager, {
        open: (
          input: { terminalId: string; cwd: string },
          options: { command: TerminalManager.TerminalCommand },
        ) =>
          Effect.sync(() => {
            assert.equal(input.terminalId, AGENT_TERMINAL_ID);
            assert.equal(input.cwd, "/workspace");
            log.push("open");
            commands.push(options.command);
            return { status: scenario.terminalStatus ?? "running" };
          }),
        close: (input: { onlyIfIdle?: boolean }) => {
          if (scenario.nativeBusy && input.onlyIfIdle) {
            return Effect.fail(
              new TerminalProgramBusyError({ threadId, terminalId: AGENT_TERMINAL_ID }),
            );
          }
          return Effect.sync(() => void log.push("close"));
        },
      }),
    ),
    Layer.succeed(
      EventSink.EventSinkV2,
      partial(EventSink.EventSinkV2, {
        write:
          scenario.write ??
          (({
            events,
            onlyIf,
          }: {
            events: ReadonlyArray<{ payload: Record<string, unknown> }>;
            onlyIf?: Effect.Effect<boolean>;
          }) =>
            Effect.gen(function* () {
              if (scenario.failWrite?.())
                return yield* new EventSink.EventSinkWriteError({
                  eventCount: events.length,
                  cause: "write failed",
                });
              if (onlyIf === undefined || (yield* onlyIf)) {
                payloads.push(...events.map(({ payload }) => payload));
              }
            }).pipe(sql.withTransaction)),
      }),
    ),
    Layer.succeed(
      IdAllocator.IdAllocatorV2,
      partial(IdAllocator.IdAllocatorV2, {
        allocate: { event: () => Effect.succeed(EventId.make("event")) },
      }),
    ),
    ThreadCommandExecutor.layer,
  );
  const service = yield* Layer.build(
    ThreadTerminalService.layer.pipe(
      Layer.provide(context),
      Layer.provide(Layer.succeed(SqlClient.SqlClient, sql)),
    ),
  ).pipe(
    Effect.flatMap((built) =>
      ThreadTerminalService.ThreadTerminalService.pipe(Effect.provide(built)),
    ),
  );
  return { service, held, log, payloads, commands };
});

it.effect("closes the session first, holds the thread until the program exits, then says so", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    yield* h.service.continueInTerminal({ threadId });
    assert.deepEqual(h.log, ["release", "command", "open"]);
    assert.isTrue(h.held.has(threadId));

    const second = yield* h.service.continueInTerminal({ threadId }).pipe(Effect.flip);
    assert.equal(second.reason, "already-open");
    assert.isTrue(h.held.has(threadId));

    const returning = yield* h.service.returnToFox(threadId).pipe(Effect.forkChild);
    yield* Effect.yieldNow;
    assert.equal(h.log.at(-1), "close");
    assert.isTrue(h.held.has(threadId), "a closed terminal may still write");
    h.commands[0]!.onExit();
    yield* Fiber.join(returning);
    assert.isFalse(h.held.has(threadId));
    assert.deepEqual(h.payloads, []);
  }).pipe(Effect.scoped, Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("leaves a working native program in control", () =>
  Effect.gen(function* () {
    const h = yield* setup({ nativeBusy: true });
    yield* h.service.continueInTerminal({ threadId });

    const result = yield* h.service.returnToFox(threadId).pipe(Effect.flip);

    assert.equal(result.reason, "turn-running");
    assert.isTrue(h.held.has(threadId));
    assert.notInclude(h.log, "close");
  }).pipe(Effect.scoped, Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect.each([
  [{ runStatus: "running" }, "turn-running", []],
  [{ rollback: "pending" }, "turn-running", []],
  [{ noRuns: true }, "no-session", []],
  [{ unsupported: true }, "unsupported", []],
  [{ maxRuntimeMode: "approval-required" }, "managed-policy", []],
  [{ secretEnvironment: true }, "stored-credentials", []],
  [{ release: "background-work" }, "background-work", ["release"]],
  [{ release: "turn-running" }, "turn-running", ["release"]],
] as const)("refuses %j as %s and frees the thread", ([scenario, reason, log]) =>
  Effect.gen(function* () {
    const h = yield* setup(scenario);
    const error = yield* h.service.continueInTerminal({ threadId }).pipe(Effect.flip);
    assert.instanceOf(error, ThreadTerminalUnavailableError);
    assert.equal(error.reason, reason);
    assert.deepEqual(h.log, [...log]);
    assert.equal(h.held.size, 0);
  }).pipe(Effect.scoped, Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("imports native activity once and captures its baseline before admitting Fox turns", () =>
  Effect.gen(function* () {
    const createdAt = "2026-03-17T19:12:28Z";
    const h = yield* setup({
      history: [
        { role: "user", text: "Edit the file", createdAt },
        { type: "file_change", fileName: "app.ts", createdAt },
        { role: "assistant", text: "Done", createdAt },
      ],
    });
    yield* h.service.continueInTerminal({ threadId });
    h.commands[0]!.onExit();
    yield* h.service.returnToFox(threadId);
    yield* h.service.returnToFox(threadId);
    assert.equal(h.log.at(-1), "baseline");
    assert.deepEqual(
      h.payloads.filter(({ type }) => type !== undefined).map(({ type }) => type),
      ["user_message", "file_change", "assistant_message"],
    );
    assert.isFalse(h.held.has(threadId));
  }).pipe(Effect.scoped, Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("keeps a failed start available to display in the tab", () =>
  Effect.gen(function* () {
    const h = yield* setup({ terminalStatus: "error" });
    const snapshot = yield* h.service.continueInTerminal({ threadId });
    assert.equal(snapshot.status, "error");
    assert.isFalse(h.held.has(threadId));
  }).pipe(Effect.scoped, Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("holds the thread when a native return write fails and retries the same interval", () =>
  Effect.gen(function* () {
    let failWrite = true;
    const h = yield* setup({
      failWrite: () => failWrite,
      history: [{ role: "assistant", text: "Native reply", createdAt: "2026-03-17T19:12:28Z" }],
    });
    yield* h.service.continueInTerminal({ threadId });
    h.commands[0]!.onExit();
    yield* h.service.returnToFox(threadId).pipe(Effect.flip);
    assert.isTrue(h.held.has(threadId));
    assert.deepEqual(h.payloads, []);
    failWrite = false;
    yield* h.service.returnToFox(threadId);
    yield* h.service.returnToFox(threadId);
    assert.deepEqual(
      h.payloads.filter(({ type }) => type === "assistant_message").map(({ text }) => text),
      ["Native reply"],
    );
    assert.isFalse(h.held.has(threadId));
  }).pipe(Effect.scoped, Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("keeps a missing transcript pending until the scanner can read it", () =>
  Effect.gen(function* () {
    let readable = false;
    const h = yield* setup({ scan: () => (readable ? [] : null) });
    yield* h.service.continueInTerminal({ threadId });
    h.commands[0]!.onExit();
    yield* h.service.returnToFox(threadId).pipe(Effect.flip);
    assert.isTrue(h.held.has(threadId));
    readable = true;
    yield* h.service.returnToFox(threadId);
    assert.isFalse(h.held.has(threadId));
  }).pipe(Effect.scoped, Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect.each(["running", "closing", "reading", "writing", "committed"] as const)(
  "recovers a return after restarting while %s",
  (phase) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped();
      const database = SqlitePersistence.layerFromPath(path.join(dir, "return.sqlite"));
      const stores = Layer.merge(EventStore.layer, ProjectionStore.layer).pipe(
        Layer.provide(NodeCrypto.layerDigest),
        Layer.provideMerge(database),
      );
      const persistence = Layer.provideMerge(EventSink.layer, stores);
      const history = [
        {
          role: "assistant" as const,
          text: "Native reply",
          createdAt: "2026-03-17T19:12:28Z",
        },
      ];
      yield* Effect.gen(function* () {
        const sink = yield* EventSink.EventSinkV2;
        const now = yield* DateTime.now;
        yield* sink.write({ events: [threadCreatedEvent("created", makeThread(threadId, now))] });
        const readStarted = yield* Deferred.make<void>();
        const writeStarted = yield* Deferred.make<void>();
        const h = yield* setup({
          history,
          ...(phase === "reading" ? { readStarted } : {}),
          write: (input) =>
            sink.write(
              phase === "writing"
                ? {
                    ...input,
                    onlyIf: (input.onlyIf ?? Effect.succeed(true)).pipe(
                      Effect.andThen(Deferred.succeed(writeStarted, undefined)),
                      Effect.andThen(Effect.never),
                    ),
                  }
                : input,
            ),
        });
        yield* h.service.continueInTerminal({ threadId });
        if (phase === "closing") {
          yield* h.service.returnToFox(threadId).pipe(Effect.forkChild);
          yield* Effect.yieldNow;
          assert.equal(h.log.at(-1), "close");
        } else if (phase !== "running") {
          h.commands[0]!.onExit();
        }
        if (phase === "reading") yield* Deferred.await(readStarted);
        if (phase === "writing") yield* Deferred.await(writeStarted);
        if (phase === "committed") yield* h.service.returnToFox(threadId);
      }).pipe(Effect.scoped, Effect.provide(persistence));

      yield* Effect.gen(function* () {
        const sink = yield* EventSink.EventSinkV2;
        const h = yield* setup({ history, write: sink.write });
        yield* h.service.returnToFox(threadId);
        yield* h.service.returnToFox(threadId);
        const sql = yield* SqlClient.SqlClient;
        assert.deepEqual(
          yield* sql`
          SELECT json_extract(payload_json, '$.text') AS message FROM orchestration_events
          WHERE event_type = 'message.updated' AND event_id LIKE 'native-return:%'
        `,
          [{ message: "Native reply" }],
        );
        assert.isFalse(h.held.has(threadId));
      }).pipe(Effect.scoped, Effect.provide(persistence));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
