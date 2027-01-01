import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { AGENT_TERMINAL_ID } from "@t3tools/contracts/terminal";
import type { PtyExitEvent } from "@t3tools/shared/PtyAdapter";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import {
  builtInAgentMatrix,
  full,
  matrixInstanceId,
} from "../orchestration-v2/BuiltInAgentMatrix.testkit.ts";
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
const codexInstanceId = ProviderInstanceId.make("codex");
const setup = (
  runtimeMode: RuntimeMode = "full-access",
  saved: () => boolean = () => true,
  providerInstanceId = codexInstanceId,
) => {
  const typed: string[] = [];
  const layerThreads = Layer.effect(
    ThreadManagement.ThreadManagementService,
    Effect.map(ThreadManagement.ThreadManagementService, (real) =>
      ThreadManagement.ThreadManagementService.of({
        ...real,
        getThreadShell: (id) =>
          Effect.succeed(
            saved()
              ? McpToolAccessTestkit.liveThreadShell(id, { runtimeMode, providerInstanceId })
              : null,
          ),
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
          spawn: ({ args }) =>
            Effect.sync(() => {
              const printers = new Set<(data: string) => void>();
              const exits = new Set<(event: PtyExitEvent) => void>();
              return {
                pid: 9000,
                write: (data: string) => {
                  typed.push(data);
                  if (data === "draw\r") {
                    for (const print of printers) print("old\rnew\x1b[K");
                    return;
                  }
                  for (const print of printers) print(`\u001b[32mran ${data.trim()}\u001b[0m\r\n`);
                  if (args?.includes("worker")) {
                    const state = data.includes("task") ? "blocked" : "done";
                    for (const print of printers)
                      print(`\x1b]7501;state=${state}:kind=question\x07`);
                  }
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
  const layer = Layer.merge(
    McpHttpServer.layerTerminalToolkit,
    McpHttpServer.layerTerminalCliToolkit,
  ).pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provideMerge(Layer.mergeAll(layerThreads, layerProjects, layerTerminals)),
    Layer.provideMerge(McpToolkitSupport.makeMcpTestBaseLayer({ name: "mcp-terminal-toolkit" })),
  );
  return { typed, layer };
};

const call = (
  name: string,
  args: Record<string, unknown> = {},
  caller: ThreadId | null = threadId,
  providerInstanceId = codexInstanceId,
) =>
  Effect.flatMap(McpServer.McpServer, (server) =>
    server.callTool({ name, arguments: args }).pipe(
      Effect.provideService(McpSchema.McpServerClient, client),
      Effect.provideService(McpInvocationContext.McpInvocationContext, {
        environmentId: EnvironmentId.make("environment-terminal-test"),
        requestNamespace: "terminal-test",
        thread:
          caller === null
            ? undefined
            : {
                threadId: caller,
                providerSessionId: `session-${caller}`,
                providerInstanceId,
              },
        client:
          caller === null
            ? {
                sessionId: "test-cli",
                label: "test-cli",
                access: "full-access",
                localTerminal: true,
              }
            : undefined,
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

it.effect.each(builtInAgentMatrix)(
  "applies Fox Terminal access to fake $driver $variant",
  (row) => {
    const instanceId = matrixInstanceId(row);
    return Effect.forEach(
      RuntimeMode.literals,
      (mode) => {
        const effective = row.resolved[mode];
        if (effective === undefined) return Effect.void;
        const { typed, layer } = setup(effective, () => true, instanceId);
        const invoke = (name: string, args?: Record<string, unknown>) =>
          call(name, args, threadId, instanceId);
        return Effect.gen(function* () {
          const result = yield* invoke("t3_terminal_open");
          if (effective === full) {
            const { terminalId } = result;
            expect(typeof terminalId).toBe("string");
            yield* invoke("t3_terminal_type", { terminalId, text: "echo hello", key: "enter" });
            expect(
              yield* invoke("t3_terminal_wait", { terminalId, text: "ran echo hello" }),
            ).toMatchObject({ output: "ran echo hello\n" });
            expect(typed).toEqual(["echo hello\r"]);
          } else {
            expect(result).toMatchObject({ code: "capability_denied" });
            expect(typed).toEqual([]);
          }
        }).pipe(Effect.provide(layer), Effect.scoped);
      },
      { discard: true },
    );
  },
);

it.effect("a thread below Full access gets no terminal", () => {
  const { layer } = setup("auto");
  return Effect.gen(function* () {
    expect(yield* call("t3_terminal_open")).toMatchObject({ code: "capability_denied" });
    const terminals = yield* TerminalManager.TerminalManager;
    expect(yield* terminals.listMetadata).toEqual([]);
  }).pipe(Effect.provide(layer), Effect.scoped);
});

it.effect("a terminal starts a worker, sends a task and waits for its answer and result", () => {
  const { typed, layer } = setup();
  const cli = (args: Record<string, unknown>) =>
    call("t3_terminal_cli", { threadId, ...args }, null);
  return Effect.gen(function* () {
    const parent = yield* cli({ action: "open", command: ["sh", "parent"] });
    const worker = yield* cli({
      action: "open",
      command: ["sh", "worker"],
      split: "right",
      from: parent.terminalId,
    });
    const terminalId = worker.terminalId;
    expect(terminalId).not.toEqual(parent.terminalId);
    yield* cli({ action: "send", terminalId, text: "task", enter: true });
    expect(
      yield* cli({ action: "wait", terminalId, conditions: ["needs-you", "done"] }),
    ).toMatchObject({ reason: "needs-you" });
    yield* cli({ action: "send", terminalId, text: "answer", enter: true });
    expect(yield* cli({ action: "wait", terminalId, conditions: ["done"] })).toMatchObject({
      reason: "done",
    });
    expect(typed).toEqual(["task\r", "answer\r"]);
    expect(yield* cli({ action: "read", terminalId, lines: 1 })).toMatchObject({
      output: "ran answer",
    });
    expect(yield* cli({ action: "close", terminalId })).toMatchObject({ code: "invalid_request" });
    yield* cli({ action: "close", terminalId, force: true });
    expect(yield* cli({ action: "list" })).toMatchObject({
      terminals: [{ terminalId: parent.terminalId }],
    });
  }).pipe(Effect.provide(layer), Effect.scoped);
});

it.effect("a terminal tab without a saved chat opens and closes terminals beside it", () => {
  const { layer } = setup("full-access", () => false);
  const cli = (args: Record<string, unknown>) => call("t3_terminal_cli", args, null);
  return Effect.gen(function* () {
    const cwd = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    const terminals = yield* TerminalManager.TerminalManager;
    expect(yield* cli({ action: "open", threadId })).toMatchObject({ code: "thread_not_found" });
    yield* terminals.open({ threadId, terminalId: "term-1", cwd });
    const { terminalId } = yield* cli({
      action: "open",
      threadId,
      callerThreadId: threadId,
      from: "term-1",
      split: "right",
    });
    expect((yield* cli({ action: "list", all: true })).terminals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ terminalId: "term-1", cwd }),
        expect.objectContaining({ terminalId, cwd }),
      ]),
    );
    expect(yield* cli({ action: "close", threadId, terminalId, force: true })).toEqual({
      terminalId,
    });
  }).pipe(Effect.provide(layer), Effect.scoped);
});

it.effect("the CLI reads the screen and writes each concurrent paste as one block", () => {
  const { typed, layer } = setup();
  const cli = (args: Record<string, unknown>) =>
    call("t3_terminal_cli", { threadId, ...args }, null);
  return Effect.gen(function* () {
    const { terminalId } = yield* cli({ action: "open", command: ["sh", "parent"] });
    yield* cli({ action: "send", terminalId, text: "draw", enter: true });
    yield* cli({ action: "wait", terminalId, conditions: ["text:new"] });
    expect(yield* cli({ action: "read", terminalId })).toMatchObject({ output: "new" });

    yield* Effect.forEach(
      ["one\ntwo", "three\nfour"],
      (text) => cli({ action: "send", terminalId, text, enter: true }),
      { concurrency: 2 },
    );
    expect(typed.slice(1).sort()).toEqual(["one\rtwo\r", "three\rfour\r"]);

    yield* cli({ action: "close", terminalId, force: true });
    expect(yield* cli({ action: "wait", terminalId, conditions: ["exit"] })).toMatchObject({
      reason: "exit",
    });
  }).pipe(Effect.provide(layer), Effect.scoped);
});

it.effect("the terminal CLI preserves target thread limits", () => {
  const { layer } = setup("auto");
  return Effect.gen(function* () {
    expect(yield* call("t3_terminal_cli", { action: "open", threadId }, null)).toMatchObject({
      code: "capability_denied",
    });
  }).pipe(Effect.provide(layer), Effect.scoped);
});
