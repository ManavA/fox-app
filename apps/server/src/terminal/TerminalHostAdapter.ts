import { AgentScope } from "@t3tools/shared/AgentScope";
import { TERMINAL_HOST_DIRECTORY } from "@t3tools/contracts/desktopBootstrap";
import { stripAppImageRuntimeEnv } from "@t3tools/shared/appImageRuntimeEnv";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as PtyAdapter from "@t3tools/shared/PtyAdapter";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import { TERMINAL_HOST_PROTOCOL, TerminalHostConnection } from "./terminalHostClient.ts";

const BINARY = "fox-terminal-host";
const SOCKET = `v${TERMINAL_HOST_PROTOCOL}.sock`;
const ANSWER_TIMEOUT = "10 seconds";

class TerminalHostError extends Schema.TaggedError<TerminalHostError>()("TerminalHostError", {
  operation: Schema.Literals(["find", "start", "connect", "list"]),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `The terminal host failed to ${this.operation}.`;
  }
}

const openConnection = (socket: string) =>
  Effect.tryPromise({
    try: (signal) => TerminalHostConnection.open(socket, signal),
    catch: (cause) => new TerminalHostError({ operation: "connect", cause }),
  }).pipe(
    Effect.timeoutOrElse({
      duration: ANSWER_TIMEOUT,
      orElse: () => Effect.fail(new TerminalHostError({ operation: "connect" })),
    }),
  );

/** Ends the terminals that wait for a server, when none comes back for them. */
export const endHostedTerminals = Effect.fn("TerminalHost.endTerminals")(function* (
  stateDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const socket = path.join(stateDir, TERMINAL_HOST_DIRECTORY, SOCKET);
  if (!(yield* fs.exists(socket).pipe(Effect.orElseSucceed(() => false)))) return;
  yield* openConnection(socket).pipe(
    Effect.andThen((host) => Effect.promise(() => host.endTerminals())),
    Effect.timeout(ANSWER_TIMEOUT),
    // Nothing listens on the socket that a killed host leaves behind.
    Effect.catch((error) => Effect.logDebug("no terminals to end", { error })),
  );
});

/**
 * Runs terminals in the terminal host while the setting is on, else with the adapter it is given.
 * Terminals of an earlier server are found in both cases.
 */
const make = Effect.gen(function* () {
  const inProcess = yield* PtyAdapter.PtyAdapter;
  const platform = yield* HostProcess.Platform;
  if (platform === "win32") return inProcess;

  const { stateDir } = yield* ServerConfig.ServerConfig;
  const settings = yield* ServerSettings.ServerSettingsService;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const agentScope = yield* AgentScope;
  const environment = yield* HostProcess.Environment;
  const directory = path.join(stateDir, TERMINAL_HOST_DIRECTORY);
  const socket = path.join(directory, SOCKET);

  let connection: TerminalHostConnection | undefined;
  yield* Effect.addFinalizer(() => Effect.sync(() => connection?.close()));

  const findBinary = Effect.gen(function* () {
    const candidates = [
      ...(environment.FOX_TERMINAL_HOST_PATH ? [environment.FOX_TERMINAL_HOST_PATH] : []),
      // Beside the desktop app's app.asar, which holds this file in apps/server/dist.
      path.resolve(import.meta.dirname, "../../../../terminal-host", BINARY),
      path.resolve(import.meta.dirname, "../../../../native/terminal-host/target/release", BINARY),
    ];
    for (const candidate of candidates) {
      if (yield* fs.exists(candidate)) return candidate;
    }
    return yield* new TerminalHostError({ operation: "find" });
  });

  /** An update can remove the original, and an AppImage unmounts it, while the host still runs. */
  const ownCopy = Effect.fn("TerminalHost.ownCopy")(function* (binary: string) {
    const bytes = yield* fs.readFile(binary);
    const hash = Hex.encode(yield* digest.digest(Digest.sha256, bytes)).slice(0, 16);
    const copy = path.join(directory, `${BINARY}-${hash}`);
    if (yield* fs.exists(copy)) return copy;
    yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
    const old = (yield* fs.readDirectory(directory)).filter((name) => name.startsWith(BINARY));
    const next = path.join(directory, `next-${BINARY}`);
    yield* fs.writeFile(next, bytes, { mode: 0o700 });
    yield* fs.rename(next, copy);
    yield* Effect.forEach(old, (name) => fs.remove(path.join(directory, name)));
    return copy;
  });

  const start = Effect.gen(function* () {
    const launch = yield* agentScope.wrap({
      command: yield* ownCopy(yield* findBinary),
      args: [directory],
      name: "terminal-host",
      env: environment,
      survivesRestart: true,
    });
    const child = yield* spawner.spawn(
      ChildProcess.make(launch.command, launch.args, {
        cwd: directory,
        env: stripAppImageRuntimeEnv(environment),
        detached: true,
        stdin: "ignore",
        stderr: "ignore",
      }),
    );
    yield* Effect.asVoid(child.unref);
    // It says one word and closes its output once it can be reached.
    const said = yield* child.stdout.pipe(Stream.decodeText(), Stream.mkString);
    if (said === "") return yield* new TerminalHostError({ operation: "start" });
  }).pipe(
    Effect.scoped,
    Effect.timeout(ANSWER_TIMEOUT),
    Effect.mapError((cause) =>
      cause._tag === "TerminalHostError"
        ? cause
        : new TerminalHostError({ operation: "start", cause }),
    ),
  );

  const open = openConnection(socket);

  const connecting = yield* Semaphore.make(1);
  const connect = (begin: Effect.Effect<TerminalHostConnection, TerminalHostError>) =>
    connecting.withPermits(1)(
      Effect.gen(function* () {
        if (connection) return connection;
        const opened = yield* begin;
        connection = opened;
        void opened.closed.then(() => {
          if (connection === opened) connection = undefined;
        });
        return opened;
      }),
    );
  const openOrStart = open.pipe(
    Effect.catch(() =>
      // A host that is just ending can still hold the lock.
      start.pipe(Effect.andThen(open), Effect.retry({ times: 1 })),
    ),
  );

  const spawnError = (shell: string) => (cause: unknown) =>
    new PtyAdapter.PtySpawnError({ adapter: "terminal-host", shell, cause });

  const answered = (shell: string) =>
    Effect.timeoutOrElse({
      duration: ANSWER_TIMEOUT,
      orElse: () => Effect.fail(spawnError(shell)(undefined)),
    });

  return PtyAdapter.PtyAdapter.of({
    spawn: Effect.fn("TerminalHostAdapter.spawn")(function* (input) {
      const enabled = yield* settings.getSettings.pipe(
        Effect.map(({ terminalHost }) => terminalHost),
        Effect.orElseSucceed(() => false),
      );
      if (!enabled) return yield* inProcess.spawn(input);
      const host = yield* connect(openOrStart).pipe(
        Effect.tapError((error) =>
          Effect.logWarning("terminals run in the server, not in the terminal host", { error }),
        ),
        Effect.orElseSucceed(() => undefined),
      );
      if (host === undefined) return yield* inProcess.spawn(input);
      const env: Record<string, string> = {};
      for (const [name, value] of Object.entries(input.env)) {
        if (value !== undefined) env[name] = value;
      }
      return yield* Effect.tryPromise({
        try: () =>
          host.spawn({
            command: input.shell,
            args: input.args ?? [],
            env: { ...env, PWD: input.cwd, TERM: "xterm-256color" },
            cwd: input.cwd,
            cols: input.cols,
            rows: input.rows,
            keep: input.keep ?? null,
          }),
        catch: spawnError(input.shell),
      }).pipe(answered(input.shell));
    }),
    survivors: Effect.gen(function* () {
      if (!(yield* fs.exists(socket).pipe(Effect.orElseSucceed(() => false)))) return [];
      const host = yield* connect(open);
      const terminals = yield* Effect.tryPromise({
        try: () => host.list(),
        catch: (cause) => new TerminalHostError({ operation: "list", cause }),
      }).pipe(Effect.timeout(ANSWER_TIMEOUT));
      return terminals.flatMap((terminal) =>
        terminal.keep === null
          ? []
          : [
              {
                id: host.terminalName(terminal.id),
                keep: terminal.keep,
                cols: terminal.cols,
                rows: terminal.rows,
                adopt: (from: number | null) =>
                  Effect.tryPromise({
                    try: () => host.adopt(terminal, from),
                    catch: spawnError(terminal.device),
                  }).pipe(answered(terminal.device)),
              },
            ],
      );
    }).pipe(
      Effect.catch((error) =>
        // Nothing listens on the socket that a killed host leaves behind.
        Effect.logDebug("no terminals to adopt", { error }).pipe(Effect.as([])),
      ),
    ),
  });
});

export const layer = Layer.effect(PtyAdapter.PtyAdapter, make);
