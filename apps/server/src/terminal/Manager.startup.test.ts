// oxlint-disable-next-line effecttsgo/node-builtin-import -- Produces the fake program’s control sequence.
import * as NodeCrypto from "node:crypto";
import * as NodeCryptoServices from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  DEFAULT_TERMINAL_ID,
  ThreadTerminalUnavailableError,
  type TerminalSessionSnapshot,
} from "@t3tools/contracts/terminal";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { PtySpawnError, type PtyExitEvent, type PtyProcess } from "@t3tools/shared/PtyAdapter";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vite-plus/test";
import * as ProcessRunner from "../processRunner.ts";
import { makeWithOptions } from "./Manager.ts";

const node = Layer.mergeAll(NodeServices.layer, NodeCryptoServices.layer);
const services = Layer.mergeAll(node, ProcessRunner.layer.pipe(Layer.provide(node)));

function fakePtyProcess(): PtyProcess {
  const exitListeners = new Set<(event: PtyExitEvent) => void>();
  return {
    pid: 42,
    write: () => {},
    resize: () => {},
    kill: () => {
      for (const listener of exitListeners) listener({ exitCode: 0, signal: null });
    },
    onData: () => () => {},
    onExit: (listener) => {
      exitListeners.add(listener);
      return () => exitListeners.delete(listener);
    },
  };
}

it.layer(services, { excludeTestServices: true })("terminal startup deadlines", (it) => {
  it.effect("resumes a native agent with its model and last task title after restart", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "native-agent-" });
      const sessionId = "a23c32d7-a8a0-40f2-b453-bfb5c615335d";
      const input = { cwd, threadId: "thread", terminalId: `native-claude-${sessionId}` };
      const launches: Array<{ command: string; args: readonly string[]; cwd: string }> = [];
      let emitOutput: ((data: string) => void) | undefined;
      const modelArgs = [
        "--model",
        "claude-sonnet-5-6",
        "--effort",
        "medium",
        "--settings",
        '{"fastMode":false}',
      ];
      const writes: string[] = [];

      const conversations = path.join(cwd, "claude", "projects", "-project");
      yield* fs.makeDirectory(conversations, { recursive: true });
      yield* fs.writeFileString(path.join(conversations, `${sessionId}.jsonl`), '{"type":"user"}');
      const manager = makeWithOptions({
        logsDir: cwd,
        env: { CLAUDE_CONFIG_DIR: path.join(cwd, "claude") },
        shellResolver: () => "fallback-shell",
        ptyAdapter: {
          spawn: ({ shell, args, cwd }) =>
            Effect.sync(() => {
              launches.push({ command: shell, args: args ?? [], cwd });
              return {
                ...fakePtyProcess(),
                write: (data) => writes.push(data.toString()),
                onData: (listener) => {
                  emitOutput = listener;
                  return () => {
                    emitOutput = undefined;
                  };
                },
              };
            }),
        },
      }).pipe(Effect.provideService(SpawnExecutableResolution, (command) => command));
      const attach = (terminals: Effect.Success<typeof manager>) =>
        Effect.gen(function* () {
          const snapshots: TerminalSessionSnapshot[] = [];
          const stop = yield* terminals.attachStream(input, (event) =>
            Effect.sync(() => {
              if (event.type === "snapshot") snapshots.push(event.snapshot);
            }),
          );
          stop();
          return snapshots[0];
        });

      yield* Effect.scoped(
        Effect.gen(function* () {
          const terminals = yield* manager;
          expect(yield* Effect.result(terminals.open(input))).toMatchObject({ _tag: "Failure" });
          const opened = yield* terminals.open({ ...input, nativeAgentAction: "start" });
          expect(opened.status).toBe("running");
          expect((yield* attach(terminals))?.pid).toBe(opened.pid);
          const sawDirectoryTitle = yield* Deferred.make<void>();
          const stopDirectory = yield* terminals.subscribe((event) =>
            event.type === "output" && event.data.includes("directory title")
              ? Deferred.succeed(sawDirectoryTitle, undefined)
              : Effect.void,
          );
          emitOutput?.(`\x1b]2;${path.basename(cwd)}\x07directory title\r\n`);
          yield* Deferred.await(sawDirectoryTitle);
          stopDirectory();
          expect((yield* attach(terminals))?.label).toBe("Claude Code");
          const seenOutput = yield* Deferred.make<void>();
          const stop = yield* terminals.subscribe((event) =>
            event.type === "output" && event.data.includes("native scrollback")
              ? Deferred.succeed(seenOutput, undefined)
              : Effect.void,
          );
          emitOutput?.("\x1b]2;Native test\x07native scrollback\r\n");
          yield* Deferred.await(seenOutput);
          stop();
          expect(yield* attach(terminals)).toMatchObject({
            pid: opened.pid,
            label: "Native test",
            history: expect.stringContaining("native scrollback"),
          });
          expect(writes).toEqual([]);

          yield* terminals.open({ ...input, nativeAgentAction: "start" });
          expect(launches).toEqual([
            { command: "claude", args: ["--session-id", sessionId, ...modelArgs], cwd },
          ]);
        }),
      );

      yield* Effect.scoped(
        Effect.gen(function* () {
          const terminals = yield* manager;
          expect(yield* terminals.inspectTab(input)).toEqual({ title: "Native test" });
          expect(yield* terminals.inspectTab({ ...input, checkUnused: true })).toEqual({
            title: "Native test",
            unused: false,
          });
          expect(launches).toHaveLength(1);
          expect(yield* attach(terminals)).toMatchObject({
            status: "running",
            label: "Native test",
            history: expect.stringContaining("native scrollback"),
          });
          expect(launches).toHaveLength(2);
          expect(launches[1]).toEqual({
            command: "claude",
            args: ["--resume", sessionId, ...modelArgs],
            cwd,
          });
        }),
      );
    }),
  );

  it.effect("keeps running terminals and saved scrollback out of unused-tab cleanup", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "unused-terminal-" });
      const manager = yield* makeWithOptions({
        logsDir: cwd,
        shellResolver: () => "fallback-shell",
        ptyAdapter: { spawn: () => Effect.succeed(fakePtyProcess()) },
      });
      const input = { cwd, threadId: "shell", terminalId: DEFAULT_TERMINAL_ID, checkUnused: true };
      expect(yield* manager.inspectTab(input)).toEqual({ title: null, unused: true });
      yield* fs.writeFileString(path.join(cwd, "shell.log"), "$ echo kept\r\nkept\r\n");
      expect(yield* manager.inspectTab(input)).toMatchObject({ unused: false });

      const empty = { ...input, threadId: "running" };
      expect(yield* manager.inspectTab(empty)).toMatchObject({ unused: true });
      yield* manager.open(empty);
      expect(yield* manager.inspectTab(empty)).toMatchObject({ unused: false });
    }),
  );

  it.effect("hands a native session over only after exit and retires the tab", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "native-handoff-" });
      const sessionId = "a23c32d7-a8a0-40f2-b453-bfb5c615335d";
      const input = {
        cwd,
        threadId: "native-draft",
        terminalId: `native-claude-${sessionId}`,
      };
      const process = fakePtyProcess();
      let exited = false;
      process.onExit(() => {
        exited = true;
      });
      const manager = yield* makeWithOptions({
        logsDir: cwd,
        ptyAdapter: { spawn: () => Effect.succeed(process) },
      }).pipe(Effect.provideService(SpawnExecutableResolution, (command) => command));

      const selection = {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "opus",
        options: [{ id: "effort", value: "high" }],
      };
      yield* manager.open({
        ...input,
        nativeAgentAction: "start",
        nativeModelSelection: selection,
      });
      yield* manager
        .handoffNative(input, () =>
          Effect.fail(
            new ThreadTerminalUnavailableError({
              threadId: ThreadId.make(input.threadId),
              reason: "history-unavailable",
            }),
          ),
        )
        .pipe(Effect.flip);
      expect(yield* manager.listMetadata).toMatchObject([
        { terminalId: input.terminalId, nativeSessionHandoffPending: true },
      ]);
      expect(
        yield* Effect.result(manager.open({ ...input, nativeAgentAction: "retry" })),
      ).toMatchObject({ _tag: "Failure" });
      const adopted = yield* manager.handoffNative(
        input,
        ({ id, modelSelection, providerInstanceId }) =>
          Effect.sync(() => {
            expect(exited).toBe(true);
            expect(modelSelection).toEqual(selection);
            expect(providerInstanceId).toBe(selection.instanceId);
            return id;
          }),
      );

      expect(adopted).toBe(sessionId);
      expect(
        yield* Effect.result(manager.open({ ...input, nativeAgentAction: "resume" })),
      ).toMatchObject({ _tag: "Failure" });
    }),
  );

  it.effect("lets an interrupted handoff be retried after a restart", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "native-handoff-retry-" });
      const input = {
        cwd,
        threadId: "native-draft",
        terminalId: "native-claude-a23c32d7-a8a0-40f2-b453-bfb5c615335d",
      };
      const manager = makeWithOptions({
        logsDir: cwd,
        ptyAdapter: { spawn: () => Effect.sync(fakePtyProcess) },
      }).pipe(Effect.provideService(SpawnExecutableResolution, (command) => command));
      yield* Effect.scoped(
        Effect.gen(function* () {
          const terminals = yield* manager;
          yield* terminals.open({ ...input, nativeAgentAction: "start" });
        }),
      );

      const record = (yield* fs.readDirectory(cwd)).find((name) => name.endsWith(".native"));
      expect(record).toBeDefined();
      const file = path.join(cwd, record!);
      yield* fs.rename(file, `${file}-handoff`);

      yield* Effect.scoped(
        Effect.gen(function* () {
          const terminals = yield* manager;
          const stop = yield* terminals.attachStream(input, () => Effect.void);
          stop();
          expect(yield* terminals.listMetadata).toMatchObject([
            { terminalId: input.terminalId, nativeSessionHandoffPending: true },
          ]);
          expect(
            yield* Effect.result(terminals.open({ ...input, nativeAgentAction: "resume" })),
          ).toMatchObject({ _tag: "Failure" });
          expect(yield* terminals.handoffNative(input, ({ id }) => Effect.succeed(id))).toBe(
            "a23c32d7-a8a0-40f2-b453-bfb5c615335d",
          );
        }),
      );
    }),
  );

  it.effect.each([
    { does: "resumes", when: "it began the only conversation", result: "resume" },
    { does: "asks for", when: "two panes could own it", others: 1, result: "page" },
    {
      does: "asks for",
      when: "its title is saved but nothing else",
      title: true,
      folder: null,
      result: "page",
    },
    {
      does: "starts",
      when: "the only conversation is of another folder",
      folder: "other",
      result: "fresh",
    },
    { does: "starts", when: "nobody wrote in it", folder: null, result: "fresh" },
    { does: "starts", when: "nobody wrote in two panes", others: 1, folder: null, result: "fresh" },
  ] as ReadonlyArray<{
    does: string;
    when: string;
    others?: number;
    title?: boolean;
    folder?: "other" | null;
    result: "resume" | "page" | "fresh";
  }>)(
    "$does a Codex pane stopped before its id was saved when $when",
    ({ others = 0, title, folder = "same", result }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "native-codex-stop-" });
        const cwd = path.join(root, "project");
        const other = path.join(root, "other");
        const logsDir = path.join(root, "logs");
        yield* Effect.forEach([cwd, other], (folder) => fs.makeDirectory(folder));
        const pane = (terminalId: string) => ({ cwd, threadId: terminalId, terminalId });
        const input = pane("native-codex-a23c32d7-a8a0-40f2-b453-bfb5c615335d");
        const idle = pane("native-codex-1c2b32d7-a8a0-40f2-b453-bfb5c615335d");
        const sessionId = "aa897612-7df9-426c-8937-f1f16fa18e09";
        const launches: Array<readonly string[]> = [];
        const manager = makeWithOptions({
          logsDir,
          env: { CODEX_HOME: path.join(root, "codex") },
          codexRolloutPaths: () => Effect.succeed([]),
          ptyAdapter: {
            spawn: ({ args }) =>
              Effect.sync(() => {
                launches.push(args ?? []);
                return {
                  ...fakePtyProcess(),
                  onData: (listener) => {
                    listener("Codex\r\n");
                    return () => {};
                  },
                };
              }),
          },
        }).pipe(Effect.provideService(SpawnExecutableResolution, (command) => command));

        yield* Effect.scoped(
          Effect.gen(function* () {
            const terminals = yield* manager;
            yield* terminals.open({ ...input, nativeAgentAction: "start" });
            if (others > 0) yield* terminals.open({ ...idle, nativeAgentAction: "start" });
            const timestamp = DateTime.formatIso(yield* DateTime.now);
            if (title) {
              const record = (yield* fs.readDirectory(logsDir)).find((name) =>
                name.endsWith(".native"),
              );
              yield* fs.writeFileString(path.join(logsDir, `${record}-title`), "Fix the tests");
            }
            if (folder === null) return;
            const day = path.join(root, "codex", "sessions", ...timestamp.slice(0, 10).split("-"));
            yield* fs.makeDirectory(day, { recursive: true });
            yield* fs.writeFileString(
              path.join(day, `rollout-2026-03-17T19-12-28-${sessionId}.jsonl`),
              JSON.stringify({
                type: "session_meta",
                payload: { id: sessionId, cwd: folder === "same" ? cwd : other, timestamp },
              }) + "\n",
            );
          }),
        );
        launches.length = 0;

        yield* Effect.scoped(
          Effect.gen(function* () {
            const terminals = yield* manager;
            const stop = yield* terminals.attachStream(input, () => Effect.void);
            stop();
            const [terminal] = yield* terminals.listMetadata;
            if (result !== "page") {
              if (result === "resume")
                expect(launches[0]?.slice(0, 2)).toEqual(["resume", sessionId]);
              else expect(launches[0]).not.toContain("resume");
              expect(launches).toHaveLength(1);
              expect(terminal?.status).toBe("running");
              expect(terminal?.nativeConversationMissing).toBeUndefined();
              return;
            }
            expect(launches).toEqual([]);
            expect(terminal).toMatchObject({ status: "exited", nativeConversationMissing: true });
            yield* terminals.open({ ...input, nativeAgentAction: "retry" });
            expect(launches[0]).not.toContain("resume");
            const [again] = yield* terminals.listMetadata;
            expect(again).toMatchObject({ status: "running" });
            expect(again?.nativeConversationMissing).toBeUndefined();
          }),
        );
      }),
  );

  it.effect.each([
    { does: "resumes", lines: ['{"type":"user"}'], title: false, args: "--resume" },
    {
      does: "starts afresh, for lack of a message,",
      lines: ['{"type":"mode"}'],
      title: false,
      args: "--session-id",
    },
    { does: "starts afresh, for lack of a file,", lines: null, title: false, args: "--session-id" },
    { does: "asks for, as its conversation is lost,", lines: null, title: true, args: null },
  ])("$does a Claude pane after a restart", ({ lines, title, args }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "native-claude-stop-" });
      const logsDir = path.join(root, "logs");
      const id = "a23c32d7-a8a0-40f2-b453-bfb5c615335d";
      const input = { cwd: root, threadId: "claude-draft", terminalId: `native-claude-${id}` };
      const launches: Array<readonly string[]> = [];
      const manager = makeWithOptions({
        logsDir,
        env: { CLAUDE_CONFIG_DIR: path.join(root, "claude") },
        ptyAdapter: {
          spawn: ({ args }) =>
            Effect.sync(() => {
              launches.push(args ?? []);
              return fakePtyProcess();
            }),
        },
      }).pipe(Effect.provideService(SpawnExecutableResolution, (command) => command));
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* (yield* manager).open({ ...input, nativeAgentAction: "start" });
        }),
      );
      const project = path.join(root, "claude", "projects", "-project");
      yield* fs.makeDirectory(project, { recursive: true });
      if (lines) yield* fs.writeFileString(path.join(project, `${id}.jsonl`), lines.join("\n"));
      if (title) {
        const record = (yield* fs.readDirectory(logsDir)).find((name) => name.endsWith(".native"));
        yield* fs.writeFileString(path.join(logsDir, `${record}-title`), "Fix the tests");
      }
      launches.length = 0;

      yield* Effect.scoped(
        Effect.gen(function* () {
          const terminals = yield* manager;
          const stop = yield* terminals.attachStream(input, () => Effect.void);
          stop();
          const [terminal] = yield* terminals.listMetadata;
          if (args === null) {
            expect(launches).toEqual([]);
            expect(terminal).toMatchObject({ status: "exited", nativeConversationMissing: true });
            yield* terminals.open({ ...input, nativeAgentAction: "retry" });
          } else expect(terminal?.nativeConversationMissing).toBeUndefined();
          expect(launches.map((launch) => launch.slice(0, 2))).toEqual([
            [args ?? "--session-id", id],
          ]);
        }),
      );
    }),
  );

  it.effect("restores Codex using the rollout opened by its own process", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "native-codex-" });
      const input = {
        cwd,
        threadId: "codex-draft",
        terminalId: "native-codex-a23c32d7-a8a0-40f2-b453-bfb5c615335d",
      };
      const sessionId = "aa897612-7df9-426c-8937-f1f16fa18e09";
      const path = yield* Path.Path;
      const rollout = path.join(cwd, `rollout-2026-03-17T19-12-28-${sessionId}.jsonl`);
      const launches: Array<readonly string[]> = [];
      const manager = makeWithOptions({
        logsDir: cwd,
        codexRolloutPaths: (pids) => {
          expect(pids).toContain(42);
          return Effect.succeed([rollout]);
        },
        ptyAdapter: {
          spawn: ({ args, env }) =>
            Effect.gen(function* () {
              launches.push(args ?? []);
              expect(env.FOX_NATIVE_SESSION_REPORT).toBeUndefined();
              yield* fs
                .writeFileString(
                  rollout,
                  JSON.stringify({
                    type: "session_meta",
                    payload: { id: sessionId, cwd, instructions: "x".repeat(30 * 1024) },
                  }) +
                    "\n" +
                    JSON.stringify({
                      type: "event_msg",
                      payload: { type: "user_message", message: "Find the failing test | repo" },
                    }) +
                    "\n" +
                    JSON.stringify({ type: "tool_output", output: "x".repeat(80 * 1024) }) +
                    "\n",
                )
                .pipe(Effect.orDie);
              return fakePtyProcess();
            }),
        },
      }).pipe(Effect.provideService(SpawnExecutableResolution, (command) => command));

      yield* Effect.scoped(
        Effect.gen(function* () {
          const terminals = yield* manager;
          yield* terminals.open({ ...input, nativeAgentAction: "start" });
          const stop = yield* terminals.attachStream(input, () => Effect.void);
          stop();
          expect(yield* terminals.listMetadata).toMatchObject([
            { terminalId: input.terminalId, label: "Find the failing test | repo" },
          ]);
          expect(launches[0]).toContain("--no-daemon");
          expect(launches[0]).toContain('tui.terminal_title=["thread-name"]');
          expect(launches[0]).toContain("gpt-6.2-sol");
          expect(launches[0]).toContain('service_tier="default"');
          expect(launches[0]?.join(" ")).not.toContain("hooks.SessionStart");
        }),
      );

      yield* Effect.scoped(
        Effect.gen(function* () {
          const terminals = yield* manager;
          const opened = yield* terminals.open({
            ...input,
            nativeAgentAction: "resume",
            nativeModelSelection: {
              instanceId: ProviderInstanceId.make("codex"),
              model: "gpt-6-sol",
              options: [
                { id: "reasoningEffort", value: "low" },
                { id: "serviceTier", value: "fast" },
              ],
            },
          });
          expect(opened.status).toBe("running");
          expect(opened.label).toBe("Find the failing test | repo");
          expect(launches[1]).toEqual([
            "resume",
            sessionId,
            "--no-daemon",
            "--model",
            "gpt-6-sol",
            "-c",
            'model_reasoning_effort="low"',
            "-c",
            'service_tier="fast"',
            "-c",
            'tui.terminal_title=["thread-name"]',
          ]);
        }),
      );
    }),
  );

  it.effect.each([
    {
      agent: "opencode",
      command: "opencode",
      id: "ses_test",
      args: ["--session", "ses_test", "--standalone"],
    },
    {
      agent: "deepseek",
      command: "dsh",
      id: "dsh-session",
      args: ["--profile", "tui", "--resume", "dsh-session"],
    },
  ] as const)("restores a reported $agent session after restart", ({ agent, command, args }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "native-report-" });
      const input = {
        cwd,
        threadId: "test",
        terminalId: `native-${agent}-a23c32d7-a8a0-40f2-b453-bfb5c615335d`,
      };
      const launches: Array<{ command: string; args: readonly string[] }> = [];
      let emitOutput: ((data: string) => void) | undefined;
      let report = "";
      const manager = makeWithOptions({
        logsDir: cwd,
        ptyAdapter: {
          spawn: ({ shell, args: argv, env }) =>
            Effect.sync(() => {
              launches.push({ command: shell, args: argv ?? [] });
              const token = env.OSC7577_TOKEN;
              expect(token).toBeDefined();
              const encoded = [command, ...args]
                .map((word) => Buffer.from(word).toString("base64"))
                .join(",");
              const body = `pid=42:time=1:argv=${encoded}`;
              report = `]7577;${body}:mac=${NodeCrypto.createHash("sha256").update(`${body}:${token}`).digest("hex")}`;
              return {
                ...fakePtyProcess(),
                onData: (listener) => {
                  emitOutput = listener;
                  return () => {
                    emitOutput = undefined;
                  };
                },
              };
            }),
        },
      }).pipe(
        Effect.provideService(SpawnExecutableResolution, (candidate) =>
          candidate === command ? candidate : undefined,
        ),
      );

      yield* Effect.scoped(
        Effect.gen(function* () {
          const terminals = yield* manager;
          yield* terminals.open({ ...input, nativeAgentAction: "start" });
          const received = yield* Deferred.make<void>();
          const stop = yield* terminals.subscribe((event) =>
            event.type === "output" ? Deferred.succeed(received, undefined) : Effect.void,
          );
          emitOutput?.(report);
          yield* Deferred.await(received);
          stop();
        }),
      );

      yield* Effect.scoped(
        Effect.gen(function* () {
          const terminals = yield* manager;
          yield* terminals.open({ ...input, nativeAgentAction: "resume" });
          const resumed = launches[1];
          expect(resumed?.command).toBe(command);
          expect(
            resumed?.args.filter(
              (_, index, argv) => argv[index - 1] !== "--patch" && argv[index] !== "--patch",
            ),
          ).toEqual(args);
        }),
      );
    }),
  );

  it.effect.each([
    { agent: "codex", command: "codex" },
    { agent: "opencode", command: "opencode" },
    { agent: "deepseek", command: "deepseek" },
    { agent: "antigravity", command: "antigravity" },
  ] as const)(
    "launches $agent without using a shell or guessing which session to resume",
    ({ agent, command }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "native-agent-" });
        const threadId = `thread-${agent}`;
        const input = {
          cwd,
          threadId,
          terminalId: `native-${agent}-a23c32d7-a8a0-40f2-b453-bfb5c615335d`,
        };
        const launches: Array<{ shell: string; args: readonly string[] }> = [];
        const manager = yield* makeWithOptions({
          logsDir: cwd,
          shellResolver: () => "fallback-shell",
          ptyAdapter: {
            spawn: ({ shell, args }) =>
              Effect.sync(() => {
                launches.push({ shell, args: args ?? [] });
                return fakePtyProcess();
              }),
          },
        }).pipe(
          Effect.provideService(SpawnExecutableResolution, (candidate) =>
            candidate === command ? candidate : undefined,
          ),
        );
        expect((yield* manager.open({ ...input, nativeAgentAction: "start" })).status).toBe(
          "running",
        );
        expect(
          yield* Effect.result(manager.open({ ...input, nativeAgentAction: "resume" })),
        ).toMatchObject({ _tag: "Failure" });
        expect(launches).toHaveLength(1);
        expect(launches[0]?.shell).toBe(command);
        if (agent !== "codex")
          expect(launches[0]?.args).toEqual(agent === "deepseek" ? ["--profile", "tui"] : []);
      }),
  );

  it.effect.each([
    { name: "reports a timeout when no shell resolves", stalled: "lookup", fallback: false },
    { name: "starts a fallback shell after a lookup stalls", stalled: "lookup", fallback: true },
    {
      name: "keeps the original PATH when the managed scan stalls",
      stalled: "scan",
      fallback: true,
    },
  ] as const)("$name", ({ stalled, fallback }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-terminal-startup-" });
      const cacheDir = path.join(cwd, "cache");
      const receiptsDir = path.join(cacheDir, "acp-registry", "package-installs");
      const waiting = yield* Deferred.make<void>();
      const spawned: Array<{ shell: string; path: string | undefined }> = [];
      let lookupRecovered = false;
      const manager = yield* makeWithOptions({
        logsDir: path.join(cwd, "logs"),
        env: { PATH: "/usr/bin" },
        shellResolver: () => "local-shell",
        ...(stalled === "scan"
          ? { managedBinaryCacheDir: cacheDir, managedBinaryToolsDir: path.join(cwd, "tools") }
          : {}),
        ptyAdapter: {
          spawn: (input) =>
            Effect.sync(() => {
              spawned.push({ shell: input.shell, path: input.env.PATH });
              return fakePtyProcess();
            }),
        },
      }).pipe(
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provideService(SpawnExecutableResolution, (command) => {
          if (stalled === "lookup" && command === "stalled-shell" && !lookupRecovered) {
            Deferred.doneUnsafe(waiting, Effect.void);
            return new Promise(() => {});
          }
          return command === "local-shell" && (fallback || lookupRecovered) ? command : undefined;
        }),
        Effect.provideService(FileSystem.FileSystem, {
          ...fs,
          readDirectory: (directory, options) =>
            stalled === "scan" && directory === receiptsDir
              ? Deferred.succeed(waiting, undefined).pipe(Effect.andThen(Effect.never))
              : fs.readDirectory(directory, options),
        }),
      );

      const input = {
        cwd,
        threadId: "thread",
        terminalId: DEFAULT_TERMINAL_ID,
        ...(stalled === "lookup" ? { env: { T3CODE_TERMINAL_SHELL: "stalled-shell" } } : {}),
      };
      const opening = yield* manager.open(input).pipe(Effect.forkChild({ startImmediately: true }));
      yield* Deferred.await(waiting);
      const disconnect = yield* Fiber.interrupt(opening).pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      yield* TestClock.adjust("16 seconds");
      yield* Fiber.join(disconnect);

      const snapshots: TerminalSessionSnapshot[] = [];
      const stop = yield* manager.attachStream(input, (event) =>
        Effect.sync(() => {
          if (event.type === "snapshot") snapshots.push(event.snapshot);
        }),
      );
      stop();

      if (fallback) {
        expect(snapshots).toEqual([expect.objectContaining({ status: "running" })]);
        expect(spawned).toEqual([{ shell: "local-shell", path: "/usr/bin" }]);
      } else {
        expect(snapshots).toEqual([
          expect.objectContaining({
            status: "error",
            error: "Terminal shell preparation timed out.",
          }),
        ]);
        expect(spawned).toEqual([]);
        lookupRecovered = true;
        expect((yield* manager.open(input)).status).toBe("running");
      }
    }).pipe(Effect.provide(TestClock.layer())),
  );
});

it.layer(services, { excludeTestServices: true })("native instance launch", (it) => {
  it.effect("launches the selected Codex account and executable", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const cwd = yield* fs.makeTempDirectoryScoped();
      const instanceId = ProviderInstanceId.make("codex-other");
      const input = {
        threadId: "native-instance",
        terminalId: "native-codex-a23c32d7-a8a0-40f2-b453-bfb5c615335d",
        cwd,
        nativeAgentAction: "start" as const,
        nativeModelSelection: { instanceId, model: "gpt-6-sol" },
      };
      const spawns: Array<{ shell: string; account: string | undefined }> = [];
      const terminals = yield* makeWithOptions({
        logsDir: cwd,
        resolveProviderInstanceEnvironment: (id) => {
          expect(id).toBe(instanceId);
          return Effect.succeed({ env: { NATIVE_TEST_ACCOUNT: "other" }, unset: [] });
        },
        resolveNativeInstance: () =>
          Effect.succeed({
            driver: ProviderDriverKind.make("codex"),
            config: { binaryPath: "custom-codex", launchArgs: "--profile other" },
          }),
        ptyAdapter: {
          spawn: ({ shell, env, args }) =>
            Effect.sync(() => {
              spawns.push({ shell, account: env.NATIVE_TEST_ACCOUNT });
              expect(args).toContain("--profile");
              return fakePtyProcess();
            }),
        },
      }).pipe(Effect.provideService(SpawnExecutableResolution, (command) => command));
      expect((yield* terminals.open(input)).status).toBe("running");
      expect(spawns).toEqual([{ shell: "custom-codex", account: "other" }]);
    }),
  );
});

it.layer(services, { excludeTestServices: true })("native startup retry", (it) => {
  it.effect("retries Claude's first spawn with the saved model and effort", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const cwd = yield* fs.makeTempDirectoryScoped();
      const input = {
        cwd,
        threadId: "native-retry",
        terminalId: "native-claude-a23c32d7-a8a0-40f2-b453-bfb5c615335d",
      };
      const attempts: Array<ReadonlyArray<string>> = [];
      const manager = yield* makeWithOptions({
        logsDir: cwd,
        ptyAdapter: {
          spawn: ({ args }) =>
            Effect.suspend(() => {
              attempts.push(args ?? []);
              return attempts.length === 1
                ? Effect.fail(new PtySpawnError({ adapter: "test" }))
                : Effect.succeed(fakePtyProcess());
            }),
        },
      }).pipe(Effect.provideService(SpawnExecutableResolution, (command) => command));
      const opened = yield* manager.open({
        ...input,
        nativeAgentAction: "start",
        nativeModelSelection: {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "opus",
          options: [{ id: "effort", value: "high" }],
        },
      });
      expect(opened.status).toBe("error");
      expect((yield* manager.open({ ...input, nativeAgentAction: "retry" })).status).toBe(
        "running",
      );
      expect(attempts).toHaveLength(2);
      expect(attempts[1]).toEqual(attempts[0]);
      expect(attempts[1]).toEqual(
        expect.arrayContaining(["--session-id", "--model", "opus", "--effort", "high"]),
      );
      expect(attempts[1]).not.toContain("--resume");
    }),
  );
});
