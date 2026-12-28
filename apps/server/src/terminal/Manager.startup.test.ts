import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { DEFAULT_TERMINAL_ID, type TerminalSessionSnapshot } from "@t3tools/contracts/terminal";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { type PtyExitEvent, type PtyProcess } from "@t3tools/shared/PtyAdapter";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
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

const node = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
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
  it.effect("launches a native agent directly and waits for explicit resume after restart", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "native-agent-" });
      const sessionId = "a23c32d7-a8a0-40f2-b453-bfb5c615335d";
      const input = { cwd, threadId: "thread", terminalId: `native-claude-${sessionId}` };
      const launches: Array<{ command: string; args: readonly string[]; cwd: string }> = [];
      let emitOutput: ((data: string) => void) | undefined;
      const writes: string[] = [];

      const manager = makeWithOptions({
        logsDir: cwd,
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
          expect(launches).toEqual([{ command: "claude", args: ["--session-id", sessionId], cwd }]);
        }),
      );

      yield* Effect.scoped(
        Effect.gen(function* () {
          const terminals = yield* manager;
          expect(yield* attach(terminals)).toMatchObject({
            status: "exited",
            pid: null,
            history: expect.stringContaining("native scrollback"),
          });
          expect(launches).toHaveLength(1);
          expect((yield* terminals.open({ ...input, nativeAgentAction: "resume" })).status).toBe(
            "running",
          );
          expect(launches[1]).toEqual({ command: "claude", args: ["--resume", sessionId], cwd });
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
        expect(launches).toEqual([{ shell: command, args: [] }]);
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
