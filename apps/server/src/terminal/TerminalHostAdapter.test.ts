// oxlint-disable effecttsgo/node-builtin-import -- decides before any test runs whether the program is built.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as PtyAdapter from "@t3tools/shared/PtyAdapter";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TerminalHostAdapter from "./TerminalHostAdapter.ts";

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
    assert.strictEqual(error.adapter, "in-process");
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
    assert.strictEqual(missing.adapter, "terminal-host");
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

it.live.skipIf(!isBuilt)("ends the terminals that no server comes back for", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "fox-term-" });
    const server = yield* startServer(home, true);
    const pty = yield* server.adapter.spawn(shell("echo up; exec sleep 100", "kept"));
    yield* outputUntil(pty, "up\r\n");
    yield* TerminalHostAdapter.endHostedTerminals(server.stateDir);
    assert.strictEqual((yield* outputUntilExit(pty)).exit.signal, 1);
    assert.deepEqual(yield* server.adapter.survivors!, []);
    yield* server.stop;
  }).pipe(Effect.scoped, Effect.provide(node)),
);
