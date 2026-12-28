import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { AGENT_TERMINAL_ID } from "@t3tools/contracts/terminal";
import type { PtyExitEvent } from "@t3tools/shared/PtyAdapter";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpToolAccessTestkit from "./McpToolAccess.testkit.ts";

const threadId = ThreadId.make("thread-terminal-test");
const otherThreadId = ThreadId.make("thread-terminal-other");

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  clientCapabilities: {},
  clientInfo: { name: "mcp-test", version: "1.0.0" },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

/** A shell that answers each typed line with a colored `ran <line>`. */
const setup = (runtimeMode: RuntimeMode = "full-access") => {
  const typed: string[] = [];
  const layerThreads = Layer.effect(
    ThreadManagement.ThreadManagementService,
    Effect.map(ThreadManagement.ThreadManagementService, (real) =>
      ThreadManagement.ThreadManagementService.of({
        ...real,
        getThreadShell: (id) =>
          Effect.succeed(McpToolAccessTestkit.liveThreadShell(id, { runtimeMode })),
      }),
    ),
  );
  const layerProjects = Layer.effect(
    ProjectService.ProjectService,
    Effect.gen(function* () {
      const real = yield* ProjectService.ProjectService;
      const workspaceRoot = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      return ProjectService.ProjectService.of({
        ...real,
        getById: (id) =>
          Effect.succeedSome({
            id,
            title: "Test",
            workspaceRoot,
            defaultModelSelection: null,
            scripts: [],
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            deletedAt: null,
          }),
      });
    }),
  );
  const layerTerminals = Layer.effect(
    TerminalManager.TerminalManager,
    Effect.gen(function* () {
      const logsDir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      return yield* TerminalManager.makeWithOptions({
        logsDir,
        processKillGraceMs: 0,
        ptyAdapter: {
          spawn: () =>
            Effect.sync(() => {
              const printers = new Set<(data: string) => void>();
              const exits = new Set<(event: PtyExitEvent) => void>();
              return {
                pid: 9000,
                write: (data: string) => {
                  typed.push(data);
                  for (const print of printers) print(`\u001b[32mran ${data.trim()}\u001b[0m\r\n`);
                },
                resize: () => {},
                kill: () => {
                  for (const exit of exits) exit({ exitCode: 0, signal: null });
                },
                onData: (listener: (data: string) => void) => {
                  printers.add(listener);
                  return () => printers.delete(listener);
                },
                onExit: (listener: (event: PtyExitEvent) => void) => {
                  exits.add(listener);
                  return () => exits.delete(listener);
                },
              };
            }),
        },
        foregroundProcessGroup: (pid) => Effect.succeed(pid),
      }).pipe(Effect.provideService(SpawnExecutableResolution, (command) => command));
    }),
  ).pipe(Layer.provide(ProcessRunner.layer));
  const layer = McpHttpServer.layerTerminalToolkit.pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provideMerge(Layer.mergeAll(layerThreads, layerProjects, layerTerminals)),
    Layer.provideMerge(McpToolkitSupport.makeMcpTestBaseLayer({ name: "mcp-terminal-toolkit" })),
  );
  return { typed, layer };
};

const call = (name: string, args: Record<string, unknown> = {}, caller = threadId) =>
  Effect.flatMap(McpServer.McpServer, (server) =>
    server.callTool({ name, arguments: args }).pipe(
      Effect.provideService(McpSchema.McpServerClient, client),
      Effect.provideService(McpInvocationContext.McpInvocationContext, {
        environmentId: EnvironmentId.make("environment-terminal-test"),
        requestNamespace: "terminal-test",
        thread: {
          threadId: caller,
          providerSessionId: `session-${caller}`,
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
        client: undefined,
        capabilities: new Set(["orchestration"] as const),
        issuedAt: 1,
      }),
      Effect.map((result) => {
        const [first] = result.content;
        return JSON.parse(first?.type === "text" ? first.text : "null") as Record<string, unknown>;
      }),
    ),
  );

it.effect("an agent types a command and gets only the output that followed", () => {
  const { typed, layer } = setup();
  return Effect.gen(function* () {
    const { terminalId } = yield* call("t3_terminal_open");
    yield* call("t3_terminal_type", { terminalId, text: "first", key: "enter" });
    yield* call("t3_terminal_wait", { terminalId, text: "ran first" });
    const { cursor } = yield* call("t3_terminal_type", {
      terminalId,
      text: "second",
      key: "enter",
    });
    expect(
      yield* call("t3_terminal_wait", { terminalId, text: "ran second", after: cursor }),
    ).toMatchObject({ output: "ran second\n", reason: "text", truncated: false });
    expect(typed).toEqual(["first\r", "second\r"]);
    expect(yield* call("t3_terminal_read", { terminalId })).toMatchObject({
      output: "ran first\nran second\n",
    });
  }).pipe(Effect.provide(layer), Effect.scoped);
});

it.effect("an agent reaches neither another thread's terminals nor its own conversation", () => {
  const { typed, layer } = setup();
  return Effect.gen(function* () {
    const { terminalId } = yield* call("t3_terminal_open");
    expect(yield* call("t3_terminal_list", {}, otherThreadId)).toEqual({ terminals: [] });
    for (const [target, caller] of [
      [terminalId, otherThreadId],
      [AGENT_TERMINAL_ID, threadId],
    ] as const) {
      expect(
        yield* call("t3_terminal_type", { terminalId: target, text: "x", key: "enter" }, caller),
      ).toMatchObject({ code: "invalid_request" });
    }
    expect(typed).toEqual([]);
  }).pipe(Effect.provide(layer), Effect.scoped);
});

it.effect("a thread below Full access gets no terminal", () => {
  const { layer } = setup("auto");
  return Effect.gen(function* () {
    expect(yield* call("t3_terminal_open")).toMatchObject({ code: "capability_denied" });
    const terminals = yield* TerminalManager.TerminalManager;
    expect(yield* terminals.listMetadata).toEqual([]);
  }).pipe(Effect.provide(layer), Effect.scoped);
});
