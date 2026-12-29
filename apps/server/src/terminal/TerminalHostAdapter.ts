import { AgentScope } from "@t3tools/shared/AgentScope";
import { END_TERMINALS_FILE, TERMINAL_HOST_DIRECTORY } from "@t3tools/contracts/desktopBootstrap";
import { stripAppImageRuntimeEnv } from "@t3tools/shared/appImageRuntimeEnv";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as PtyAdapter from "@t3tools/shared/PtyAdapter";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  canConnect,
  type ListedTerminal,
  TERMINAL_HOST_PROTOCOL,
  TerminalHostConnection,
} from "./terminalHostClient.ts";

const BINARY = "fox-terminal-host";
const SOCKET = `v${TERMINAL_HOST_PROTOCOL}.sock`;
const ANSWER_TIMEOUT = "10 seconds";
const ANY_SOCKET = /^v\d+\.sock$/;
/** What systemd-run needs. The host hands none of it on: each terminal brings its own. */
const HOST_VARIABLES = ["PATH", "HOME", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"];

/**
 * The server's own note of a terminal it left with the host. Only a terminal with one is adopted,
 * and only when it still carries the text that was written then.
 */
const TerminalRecord = Schema.fromJsonString(
  Schema.Struct({ key: Schema.String, digest: Schema.String }),
);
const decodeRecord = Schema.decodeUnknownOption(TerminalRecord);
const isHostBusyError = Schema.is(PtyAdapter.PtyHostBusyError);
const encodeRecord = Schema.encodeSync(TerminalRecord);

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
    catch: (cause) =>
      isHostBusyError(cause) ? cause : new TerminalHostError({ operation: "connect", cause }),
  }).pipe(
    Effect.timeoutOrElse({
      duration: ANSWER_TIMEOUT,
      orElse: () => Effect.fail(new TerminalHostError({ operation: "connect" })),
    }),
  );

/**
 * Ends the terminals that wait for a server, when none comes back for them. Hosts of every version
 * look for the note while no server is connected to them.
 */
export const endHostedTerminals = Effect.fn("TerminalHost.endTerminals")(
  function* (stateDir: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = path.join(stateDir, TERMINAL_HOST_DIRECTORY);
    const note = path.join(directory, END_TERMINALS_FILE);
    const runsHost = Effect.gen(function* () {
      for (const name of (yield* fs.readDirectory(directory)).filter((name) =>
        ANY_SOCKET.test(name),
      )) {
        if (yield* Effect.promise(() => canConnect(path.join(directory, name)))) return true;
      }
      return false;
    });
    if (!(yield* fs.exists(directory)) || !(yield* runsHost)) return;
    yield* fs.writeFileString(note, "");
    yield* runsHost.pipe(
      Effect.repeat({ while: (runs) => runs, schedule: Schedule.spaced("100 millis") }),
      // A host that another server uses goes on.
      Effect.timeoutOption("6 seconds"),
      Effect.ensuring(fs.remove(note, { force: true }).pipe(Effect.ignore({ log: true }))),
    );
  },
  Effect.ignore({ log: true }),
);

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
  const records = path.join(directory, "terminals");
  const recordPath = (label: string) => path.join(records, `${label}.json`);
  const random = yield* SecureRandom.SecureRandom;
  const runFork = Effect.runForkWith(yield* Effect.context<never>());

  let connection: TerminalHostConnection | undefined;
  /** Terminals of the server before can wait in a host that was busy when they were looked for. */
  let hasMissed = false;
  yield* Effect.addFinalizer(() =>
    Effect.promise(async () => connection?.close()).pipe(Effect.timeoutOption("2 seconds")),
  );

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
        env: Object.fromEntries(
          Object.entries(stripAppImageRuntimeEnv(environment)).filter(([name]) =>
            HOST_VARIABLES.includes(name),
          ),
        ),
        detached: true,
        stdin: "ignore",
      }),
    );
    yield* Effect.asVoid(child.unref);
    // It says one word once it can be reached. The end of its output can take longer: on macOS a
    // program that starts at the same time can hold the pipe open too.
    const said = yield* Stream.runHead(child.stdout);
    if (Option.isNone(said)) {
      const cause = yield* child.stderr.pipe(Stream.decodeText(), Stream.mkString);
      return yield* new TerminalHostError({ operation: "start", cause: cause.trim() });
    }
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
  const connect = (
    begin: Effect.Effect<TerminalHostConnection, TerminalHostError | PtyAdapter.PtyHostBusyError>,
  ) =>
    connecting.withPermits(1)(
      Effect.gen(function* () {
        if (connection) return connection;
        const opened = yield* begin.pipe(
          Effect.tapErrorTag("PtyHostBusyError", () => Effect.sync(() => (hasMissed = true))),
        );
        connection = opened;
        opened.onEnded = (label) => void runFork(forget(label));
        void opened.closed.then(() => {
          if (connection === opened) connection = undefined;
        });
        return opened;
      }),
    );
  const openOrStart = open.pipe(
    Effect.catchTags({
      // A host that is just ending can still hold the lock.
      TerminalHostError: () => start.pipe(Effect.andThen(open), Effect.retry({ times: 1 })),
    }),
  );

  const sha256 = (text: string) =>
    Effect.map(digest.digest(Digest.sha256, new TextEncoder().encode(text)), Hex.encode);

  const forget = (label: string) =>
    fs.remove(recordPath(label), { force: true }).pipe(Effect.ignore({ log: true }));

  /** Written before the terminal starts: without a record it ends at the next start of Fox. */
  const record = Effect.fn("TerminalHostAdapter.record")(function* (text: string) {
    const label = yield* random.uuidV4();
    const key = Hex.encode(yield* random.randomBytes(32));
    yield* fs.makeDirectory(records, { recursive: true, mode: 0o700 });
    yield* fs.writeFileString(
      recordPath(label),
      encodeRecord({ key, digest: yield* sha256(text) }),
      { mode: 0o600 },
    );
    return { label, key, text };
  });

  const spawnError = (shell: string) => (cause: unknown) =>
    new PtyAdapter.PtySpawnError({ adapter: "terminal-host", shell, cause });

  const answered = (shell: string) =>
    Effect.timeoutOrElse({
      duration: ANSWER_TIMEOUT,
      orElse: () => Effect.fail(spawnError(shell)(undefined)),
    });

  const survivor = Effect.fn("TerminalHostAdapter.survivor")(function* (
    host: TerminalHostConnection,
    terminal: ListedTerminal,
    isKnown: boolean,
  ) {
    const discard = Effect.sync(() => host.discard(terminal.id)).pipe(
      Effect.andThen(forget(terminal.label)),
    );
    const own = isKnown
      ? decodeRecord(yield* fs.readFileString(recordPath(terminal.label)))
      : Option.none();
    if (Option.isNone(own)) {
      yield* Effect.logWarning("ended a terminal that Fox has no record of", { id: terminal.id });
      yield* discard;
      return Option.none();
    }
    const { key } = own.value;
    const keep = yield* Effect.tryPromise({
      try: () => host.readKept(terminal.id, key),
      catch: (cause) => new TerminalHostError({ operation: "list", cause }),
    });
    if ((yield* sha256(keep)) !== own.value.digest) {
      yield* Effect.logWarning("ended a terminal that is not the one Fox left", {
        id: terminal.id,
      });
      yield* discard;
      return Option.none();
    }
    return Option.some<PtyAdapter.PtySurvivor>({
      id: terminal.label,
      keep,
      cols: terminal.cols,
      rows: terminal.rows,
      discard,
      adopt: (from) =>
        Effect.tryPromise({
          try: () => host.adopt(terminal, key, from),
          catch: spawnError("adopted"),
        }).pipe(answered("adopted")),
    });
  });

  return PtyAdapter.PtyAdapter.of({
    spawn: Effect.fn("TerminalHostAdapter.spawn")(function* (input) {
      const enabled = yield* settings.getSettings.pipe(
        Effect.map(({ terminalHost }) => terminalHost),
        Effect.orElseSucceed(() => false),
      );
      if (!enabled) return yield* inProcess.spawn(input);
      const isLasting = input.keep !== undefined;
      if (isLasting && hasMissed) return yield* new PtyAdapter.PtyHostBusyError();
      const host = yield* connect(openOrStart).pipe(
        Effect.tapError((error) =>
          Effect.logWarning("terminals run in the server, not in the terminal host", { error }),
        ),
        Effect.catchTags({
          TerminalHostError: () => Effect.undefined,
          PtyHostBusyError: (error) => (isLasting ? Effect.fail(error) : Effect.undefined),
        }),
      );
      if (host === undefined) return yield* inProcess.spawn(input);
      const env: Record<string, string> = {};
      for (const [name, value] of Object.entries(input.env)) {
        if (value !== undefined) env[name] = value;
      }
      const kept =
        input.keep === undefined
          ? null
          : yield* record(input.keep).pipe(Effect.mapError(spawnError(input.shell)));
      return yield* Effect.tryPromise({
        try: (signal) =>
          host.spawn(
            {
              command: input.shell,
              args: input.args ?? [],
              env: { ...env, PWD: input.cwd, TERM: "xterm-256color" },
              cwd: input.cwd,
              cols: input.cols,
              rows: input.rows,
              keep: kept,
            },
            signal,
          ),
        catch: spawnError(input.shell),
      }).pipe(
        answered(input.shell),
        Effect.tapError(() => (kept ? forget(kept.label) : Effect.void)),
      );
    }),
    survivors: Effect.gen(function* () {
      const files = yield* fs
        .readDirectory(directory)
        .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
      const older = files.filter((name) => ANY_SOCKET.test(name) && name !== SOCKET);
      for (const name of older) {
        if (yield* Effect.promise(() => canConnect(path.join(directory, name)))) {
          yield* Effect.logWarning(
            "terminals of another version of Fox go on out of sight until Fox quits",
            { socket: name },
          );
        }
      }
      if (!files.includes(SOCKET)) {
        // The host has ended, and its terminals before it.
        yield* fs.remove(records, { recursive: true, force: true });
        return [];
      }
      const host = yield* connect(open);
      hasMissed = false;
      const terminals = yield* Effect.tryPromise({
        try: () => host.list(),
        catch: (cause) => new TerminalHostError({ operation: "list", cause }),
      }).pipe(Effect.timeout(ANSWER_TIMEOUT));
      const known = (yield* fs.exists(records)) ? yield* fs.readDirectory(records) : [];
      const labels = new Set(terminals.map(({ label }) => `${label}.json`));
      yield* Effect.forEach(
        known.filter((name) => !labels.has(name)),
        (name) => forget(path.parse(name).name),
      );
      const found = yield* Effect.forEach(
        // The newest first: it is the one a person saw last.
        terminals.filter(({ id }) => !host.isOpen(id)).toReversed(),
        (terminal) =>
          survivor(host, terminal, known.includes(`${terminal.label}.json`)).pipe(
            Effect.timeout(ANSWER_TIMEOUT),
            Effect.catch((error) =>
              Effect.logWarning("cannot recognize a terminal", { id: terminal.id, error }).pipe(
                Effect.as(Option.none()),
              ),
            ),
          ),
      );
      return found.flatMap(Option.toArray);
    }).pipe(
      Effect.catchIf(
        (error) => error._tag !== "PtyHostBusyError",
        (error) =>
          // Nothing listens on the socket that a killed host leaves behind.
          Effect.logDebug("no terminals to adopt", { error }).pipe(Effect.as([])),
      ),
    ),
  });
});

export const layer = Layer.effect(PtyAdapter.PtyAdapter, make);
