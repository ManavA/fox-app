import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Command from "effect/cli/Command";

import {
  makePersistedServerRuntimeState,
  persistServerRuntimeState,
} from "../serverRuntimeState.ts";
import { terminalCommand } from "./terminal.ts";
import { ThreadToolSessionConnector } from "./thread.ts";

const env = {
  FOX_TERMINAL_ID: "term-1",
  T3CODE_THREAD_ID: "thread-1",
  T3CODE_PROJECT_ROOT: "/work/repo",
};

/** Runs `fox-app terminal <args>` inside a Fox terminal and returns what it sent. */
const runCli = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "fox-terminal-cli-" });
    yield* persistServerRuntimeState({
      path: path.join(baseDir, "userdata", "server-runtime.json"),
      state: yield* makePersistedServerRuntimeState({
        config: { host: "127.0.0.1", devUrl: undefined },
        port: 3_773,
      }),
    });
    const calls: Array<Readonly<Record<string, unknown>>> = [];
    yield* Command.runWith(terminalCommand, { version: "0.0.0" })([
      ...args,
      "--base-dir",
      baseDir,
    ]).pipe(
      Effect.provideService(ThreadToolSessionConnector, () =>
        Effect.succeed({
          call: (_tool, input) => {
            calls.push(input);
            return Effect.succeed({ structuredContent: { terminalId: "term-1", terminals: [] } });
          },
        }),
      ),
    );
    return calls;
  }).pipe(
    Effect.scoped,
    Effect.provideService(HostProcess.Environment, env),
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        NetService.layer,
        ConfigProvider.layer(ConfigProvider.fromEnv({ env: { T3CODE_PORT: "3773" } })),
      ),
    ),
  );

it.effect("the plain commands work without their optional flags", () =>
  Effect.gen(function* () {
    const [list] = yield* runCli(["list"]);
    assert.deepInclude(list, {
      action: "list",
      all: false,
      threadId: "thread-1",
      from: "term-1",
      projectRoot: "/work/repo",
    });
    const [send] = yield* runCli(["send", "term-2", "hello"]);
    assert.deepInclude(send, { terminalId: "term-2", text: "hello", enter: false });
    const [close] = yield* runCli(["close", "term-2"]);
    assert.deepInclude(close, { terminalId: "term-2", force: false });
  }),
);
