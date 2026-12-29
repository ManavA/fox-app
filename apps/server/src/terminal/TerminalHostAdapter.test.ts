// oxlint-disable effecttsgo/node-builtin-import -- decides before any test runs whether the program is built.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as PtyAdapter from "@t3tools/shared/PtyAdapter";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Scope from "effect/Scope";

import { expect } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TerminalHostAdapter from "./TerminalHostAdapter.ts";
import { TerminalHostConnection } from "./terminalHostClient.ts";

const isBuilt = NodeFS.existsSync(
  process.env.FOX_TERMINAL_HOST_PATH ??
    NodePath.resolve(
      import.meta.dirname,
      "../../../../native/terminal-host/target/release/fox-terminal-host",
    ),
);

const node = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);

const inProcess = Layer.succeed(PtyAdapter.PtyAdapter, {
  spawn: () => Effect.fail(new PtyAdapter.PtySpawnError({ adapter: "in-process" })),
});

/** The adapter as one start of the server sees it. */
const startServer = Effect.fn("startServer")(function* (home: string, terminalHost: boolean) {
  const scope = yield* Scope.make();
  const context = yield* Layer.buildWithScope(
    TerminalHostAdapter.layer.pipe(
      Layer.provide(inProcess),
      Layer.provide(ServerSettings.layerTest({ terminalHost })),
      Layer.provideMerge(ServerConfig.layerTest(home, home)),
    ),
    scope,
  );
  const adapter = yield* PtyAdapter.PtyAdapter.pipe(Effect.provide(context));
  const { stateDir } = yield* ServerConfig.ServerConfig.pipe(Effect.provide(context));
  return { adapter, stateDir, stop: Scope.close(scope, Exit.void) };
});

const shell = (script: string, keep?: string): PtyAdapter.PtySpawnInput => ({
  shell: "/bin/sh",
  args: ["-c", script],
  cwd: "/",
  cols: 80,
  rows: 24,
  env: { PATH: "/usr/bin:/bin" },
  keep,
});

const outputUntilExit = (pty: PtyAdapter.PtyProcess) =>
  Effect.callback<{ output: string; end: number | undefined; exit: PtyAdapter.PtyExitEvent }>(
    (resume) => {
      let output = "";
      let last: number | undefined;
      pty.onData((data, end) => {
        output += data;
        last = end;
      });
      pty.onExit((exit) => resume(Effect.succeed({ output, end: last, exit })));
    },
  );

const outputUntil = (pty: PtyAdapter.PtyProcess, text: string) =>
  Effect.callback<string>((resume) => {
    let output = "";
    const stop = pty.onData((data) => {
      output += data;
      if (!output.includes(text)) return;
      stop();
      resume(Effect.succeed(output));
    });
  });

it.live("leaves terminals to the server while the setting is off", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "fox-term-" });
    const { adapter, stop } = yield* startServer(home, false);
    const error = yield* Effect.flip(adapter.spawn(shell("true")));
    assert.deepInclude(error, { _tag: "PtySpawnError", adapter: "in-process" });
    yield* stop;
  }).pipe(Effect.scoped, Effect.provide(node)),
);

it.live.skipIf(!isBuilt)("runs a program and reports output, size and exit", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "fox-term-" });
    const { adapter, stop } = yield* startServer(home, true);

    const plain = yield* adapter.spawn(shell("echo $TERM; stty size; exit 3"));
    const result = yield* outputUntilExit(plain);
    assert.strictEqual(result.output, "xterm-256color\r\n24 80\r\n");
    assert.deepEqual(result.exit, { exitCode: 3, signal: 0 });

    // One write per byte, so that characters arrive in parts.
    const split = yield* adapter.spawn(
      shell('for b in 360 237 246 212 303 251; do printf "\\\\$b"; sleep 0.02; done'),
    );
    const characters = yield* outputUntilExit(split);
    assert.strictEqual(characters.output, "\u{1F98A}\u00e9");
    assert.strictEqual(characters.end, 6);

    const killed = yield* adapter.spawn(shell("exec sleep 100"));
    killed.kill("SIGKILL");
    assert.deepEqual((yield* outputUntilExit(killed)).exit, { exitCode: 0, signal: 9 });

    const missing = yield* Effect.flip(adapter.spawn({ ...shell(""), shell: "/no/such/shell" }));
    assert.deepInclude(missing, { _tag: "PtySpawnError", adapter: "terminal-host" });
    yield* stop;
  }).pipe(Effect.scoped, Effect.provide(node)),
);

it.live.skipIf(!isBuilt)("hands a running terminal to the next server", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "fox-term-" });
    const first = yield* startServer(home, true);
    const pty = yield* first.adapter.spawn(shell("echo one; read x; echo two; read x", "kept"));
    yield* outputUntil(pty, "one\r\n");
    pty.lasting!.detach();
    yield* first.stop;

    // A person who has switched the setting off since then still gets the terminal back.
    const second = yield* startServer(home, false);
    const [survivor] = yield* second.adapter.survivors!;
    assert.strictEqual(survivor!.keep, "kept");
    const adopted = yield* survivor!.adopt("one\r\n".length);
    assert.deepInclude(adopted, { missed: "", end: "one\r\n".length, lost: false });
    assert.strictEqual(adopted.process.pid, pty.pid);
    adopted.process.write("\n");
    assert.strictEqual(yield* outputUntil(adopted.process, "two"), "\r\ntwo\r\n");
    yield* second.stop;

    const third = yield* startServer(home, true);
    const [again] = yield* third.adapter.survivors!;
    const { process, missed } = yield* again!.adopt(0);
    assert.strictEqual(missed, "one\r\n\r\ntwo\r\n");
    process.write("\n");
    assert.strictEqual((yield* outputUntilExit(process)).exit.exitCode, 0);
    assert.deepEqual(yield* third.adapter.survivors!, []);
    yield* third.stop;
  }).pipe(Effect.scoped, Effect.provide(node)),
);

it.live.skipIf(!isBuilt)("opens nothing in secret while another program holds the host", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "fox-term-" });
    const first = yield* startServer(home, true);
    yield* first.adapter.spawn(shell("exec sleep 100", "kept"));
    yield* first.stop;
    const holder = yield* Effect.promise(() =>
      TerminalHostConnection.open(`${first.stateDir}/terminal-host/v1.sock`),
    );

    const next = yield* startServer(home, true);
    const refused = yield* Effect.flip(next.adapter.survivors!);
    assert.strictEqual(refused._tag, "PtyHostBusyError");
    assert.strictEqual(
      (yield* Effect.flip(next.adapter.spawn(shell("true", "kept"))))._tag,
      "PtyHostBusyError",
    );
    // What ends with the server anyway loses nothing there.
    assert.strictEqual(
      (yield* Effect.flip(next.adapter.spawn(shell("true"))))._tag,
      "PtySpawnError",
    );
    yield* Effect.promise(() => holder.close());
    // The terminals of the server before come first.
    assert.strictEqual(
      (yield* Effect.flip(next.adapter.spawn(shell("true", "kept"))))._tag,
      "PtyHostBusyError",
    );
    const [survivor] = yield* next.adapter.survivors!;
    yield* survivor!.discard;
    const pty = yield* next.adapter.spawn(shell("exit 3", "kept"));
    assert.strictEqual((yield* outputUntilExit(pty)).exit.exitCode, 3);
    yield* next.stop;
  }).pipe(Effect.scoped, Effect.provide(node)),
);

it.live("says why the host does not start", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "fox-term-" });
    const binary = `${home}/host`;
    yield* fs.writeFileString(
      binary,
      "#!/bin/sh\necho 'Fox itself runs restricted' >&2\nexit 1\n",
      {
        mode: 0o700,
      },
    );
    const messages: unknown[] = [];
    const logger = Logger.make(({ message }) => void messages.push(message));
    yield* Effect.gen(function* () {
      const { adapter, stop } = yield* startServer(home, true);
      const error = yield* Effect.flip(adapter.spawn(shell("true", "kept")));
      assert.deepInclude(error, { _tag: "PtySpawnError", adapter: "in-process" });
      yield* stop;
    }).pipe(
      Effect.provide(Logger.layer([logger])),
      Effect.provideService(HostProcess.Environment, {
        ...process.env,
        FOX_TERMINAL_HOST_PATH: binary,
      }),
    );
    assert.include(JSON.stringify(messages), "Fox itself runs restricted");
  }).pipe(Effect.scoped, Effect.provide(node)),
);

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const eventually = (check: () => boolean) =>
  Effect.promise(() => expect.poll(check, { timeout: 10_000 }).toBe(true));

it.live.skipIf(!isBuilt)("ends the terminals that no server comes back for", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "fox-term-" });
    const server = yield* startServer(home, true);
    const pty = yield* server.adapter.spawn(shell("echo up; exec sleep 100", "kept"));
    yield* outputUntil(pty, "up\r\n");
    const directory = `${server.stateDir}/terminal-host`;

    // Not while a server shows them.
    const early = yield* Effect.forkChild(TerminalHostAdapter.endHostedTerminals(server.stateDir));
    yield* eventually(() => NodeFS.existsSync(`${directory}/end-terminals`));
    // The host looks for the note once a second.
    // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- the host is a real process
    yield* Effect.sleep("2 seconds");
    assert.isTrue(isAlive(pty.pid));
    yield* Fiber.interrupt(early);
    assert.isFalse(yield* fs.exists(`${directory}/end-terminals`));

    yield* server.stop;
    yield* TerminalHostAdapter.endHostedTerminals(server.stateDir);
    assert.isFalse(isAlive(pty.pid));
    assert.notInclude(yield* fs.readDirectory(directory), "v1.sock");
    assert.isFalse(yield* fs.exists(`${directory}/end-terminals`));

    assert.lengthOf(yield* fs.readDirectory(`${directory}/terminals`), 1);
    const next = yield* startServer(home, true);
    assert.deepEqual(yield* next.adapter.survivors!, []);
    assert.isFalse(yield* fs.exists(`${directory}/terminals`));
    yield* next.stop;
  }).pipe(Effect.scoped, Effect.provide(node)),
);

it.live.skipIf(!isBuilt)("adopts only what the server has a record of", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "fox-term-" });
    const first = yield* startServer(home, true);
    const records = `${first.stateDir}/terminal-host/terminals`;
    const names: string[] = [];
    const ptys = yield* Effect.forEach(["kept", "lost", "changed"], (keep) =>
      Effect.gen(function* () {
        const pty = yield* first.adapter.spawn(shell("exec sleep 100", `private ${keep}`));
        const all = yield* fs.readDirectory(records);
        names.push(all.find((name) => !names.includes(name))!);
        return pty;
      }),
    );
    const record = yield* fs.readFileString(`${records}/${names[2]}`);
    assert.notInclude(record, "private");
    assert.strictEqual((yield* fs.stat(`${records}/${names[2]}`)).mode & 0o777, 0o600);
    yield* first.stop;
    yield* fs.remove(`${records}/${names[1]}`);
    const { key } = JSON.parse(record) as { key: string };
    yield* fs.writeFileString(`${records}/${names[2]}`, JSON.stringify({ key, digest: "00" }));

    const second = yield* startServer(home, true);
    const survivors = yield* second.adapter.survivors!;
    assert.deepEqual(
      survivors.map(({ keep }) => keep),
      ["private kept"],
    );
    yield* eventually(() => !isAlive(ptys[1]!.pid) && !isAlive(ptys[2]!.pid));
    assert.isTrue(isAlive(ptys[0]!.pid));
    assert.deepEqual(yield* fs.readDirectory(records), [names[0]!]);

    const { process } = yield* survivors[0]!.adopt(null);
    process.kill("SIGKILL");
    yield* outputUntilExit(process);
    yield* eventually(() => NodeFS.readdirSync(records).length === 0);
    yield* second.stop;
  }).pipe(Effect.scoped, Effect.provide(node)),
);

it.live.skipIf(!isBuilt || !NodeFS.existsSync("/proc/self/environ"))(
  "keeps the server's environment out of the host",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "fox-term-" });
      const server = yield* startServer(home, true).pipe(
        Effect.provideService(HostProcess.Environment, { ...process.env, SERVER_TOKEN: "private" }),
      );
      const pty = yield* server.adapter.spawn(shell("echo host $PPID; exec sleep 100"));
      const pid = /host (\d+)/.exec(yield* outputUntil(pty, "\r\n"))![1];
      const environment = yield* fs.readFileString(`/proc/${pid}/environ`);
      assert.include(environment, "PATH=");
      assert.notInclude(environment, "private");
      yield* server.stop;
    }).pipe(Effect.scoped, Effect.provide(node)),
);
