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
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";

import * as ServerSettings from "../serverSettings.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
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
  readonly terminalStatus?: "running" | "error";
}

const setup = Effect.fn("ThreadTerminalService.test.setup")(function* (scenario: Scenario = {}) {
  const held = new Set<ThreadId>();
  const log: Array<string> = [];
  const payloads: Array<Record<string, unknown>> = [];
  const noticed = yield* Deferred.make<void>();
  const commands: Array<TerminalManager.TerminalCommand> = [];
  const partial = <I, S>(tag: { readonly of: (service: S) => S } & I, service: unknown) =>
    tag.of(service as S);

  const context = Layer.mergeAll(
    Layer.succeed(ThreadsInTerminal, held),
    Layer.succeed(
      AgentSessionScanner,
      partial(AgentSessionScanner, {
        readNativeHistory: () => Effect.succeed(scenario.history ?? null),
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
            checkpointScopes: [{ kind: "root_run", cwd: "/workspace" }],
            runtimeRequests: [],
            providerThreads: [
              {
                id: "provider-thread",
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
        write: ({ events }: { events: ReadonlyArray<{ payload: Record<string, unknown> }> }) =>
          Effect.sync(() => void payloads.push(...events.map(({ payload }) => payload))).pipe(
            Effect.andThen(Deferred.succeed(noticed, undefined)),
          ),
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
  const service = yield* Layer.build(ThreadTerminalService.layer.pipe(Layer.provide(context))).pipe(
    Effect.flatMap((built) =>
      ThreadTerminalService.ThreadTerminalService.pipe(Effect.provide(built)),
    ),
  );
  return { service, held, log, payloads, noticed, commands };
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
    yield* Deferred.await(h.noticed);
    assert.deepEqual(
      h.payloads.map(({ message }) => message),
      [ThreadTerminalService.RETURNED_FROM_TERMINAL_NOTICE],
    );
  }).pipe(Effect.scoped),
);

it.effect("leaves a working native program in control", () =>
  Effect.gen(function* () {
    const h = yield* setup({ nativeBusy: true });
    yield* h.service.continueInTerminal({ threadId });

    const result = yield* h.service.returnToFox(threadId).pipe(Effect.flip);

    assert.equal(result.reason, "turn-running");
    assert.isTrue(h.held.has(threadId));
    assert.notInclude(h.log, "close");
  }).pipe(Effect.scoped),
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
  }).pipe(Effect.scoped),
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
  }).pipe(Effect.scoped),
);

it.effect("keeps a failed start available to display in the tab", () =>
  Effect.gen(function* () {
    const h = yield* setup({ terminalStatus: "error" });
    const snapshot = yield* h.service.continueInTerminal({ threadId });
    assert.equal(snapshot.status, "error");
    assert.isFalse(h.held.has(threadId));
  }).pipe(Effect.scoped),
);
