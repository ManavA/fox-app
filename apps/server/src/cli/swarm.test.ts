import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { Swarm } from "@t3tools/contracts/swarm";
import * as ConfigProvider from "effect/ConfigProvider";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as TestConsole from "effect/testing/TestConsole";
import * as Command from "effect/cli/Command";

import type { McpToolSession } from "../mcp/AcpMcpStdioBridge.ts";
import { SwarmToolkit } from "../mcp/toolkits/swarm/tools.ts";
import {
  makePersistedServerRuntimeState,
  persistServerRuntimeState,
} from "../serverRuntimeState.ts";
import { ThreadToolSessionConnector } from "./thread.ts";
import { swarmCommand } from "./swarm.ts";

const none = { swarms: [], running: 0, limit: 16 };
const answering =
  (...results: ReadonlyArray<object>): McpToolSession["call"] =>
  () => {
    const [next, ...later] = results;
    if (later.length > 0) results = later;
    return Effect.succeed({ structuredContent: { ...next } });
  };

/** Runs `fox-app swarm <args>` against a live-looking server whose t3_swarm is `call`. */
const runCli = (
  args: ReadonlyArray<string>,
  call: McpToolSession["call"],
  environment: NodeJS.ProcessEnv = {},
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-swarm-cli-" });
    yield* persistServerRuntimeState({
      path: path.join(baseDir, "userdata", "server-runtime.json"),
      state: yield* makePersistedServerRuntimeState({
        config: { host: "127.0.0.1", devUrl: undefined },
        port: 3_773,
      }),
    });
    const calls: Array<Readonly<Record<string, unknown>>> = [];
    let headers: Readonly<Record<string, string>> | undefined;
    const error = yield* Command.runWith(swarmCommand, { version: "0.0.0" })([
      ...args,
      "--base-dir",
      baseDir,
    ]).pipe(
      Effect.provideService(ThreadToolSessionConnector, (options) => {
        headers = options.headers;
        return Effect.succeed({
          call: (tool, input) => {
            calls.push(input);
            return call(tool, input);
          },
        });
      }),
      Effect.flip,
      Effect.orElseSucceed(() => undefined),
    );
    return { error, calls, headers, lines: yield* TestConsole.logLines };
  }).pipe(
    Effect.scoped,
    // Not this process's own: a test run inside an agent's thread would answer as that thread.
    Effect.provideService(HostProcess.Environment, environment),
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        NetService.layer,
        ConfigProvider.layer(ConfigProvider.fromEnv({ env: { T3CODE_PORT: "3773" } })),
      ),
    ),
  );

it.effect("start gives each task the next provider in turn", () =>
  Effect.gen(function* () {
    const { error, calls } = yield* runCli(
      ["start", "--thread", "thread-1", "--provider", "claudeAgent, codex", "One", "Two", "Three"],
      answering(none),
    );
    assert.isUndefined(error);
    assert.deepStrictEqual(calls, [
      {
        action: "start",
        threadId: "thread-1",
        tasks: [
          { task: "One", provider: "claudeAgent" },
          { task: "Two", provider: "codex" },
          { task: "Three", provider: "claudeAgent" },
        ],
      },
    ]);
  }),
);

it.effect.each([
  { who: "the person", env: {}, says: { "t3-started-by-user": "true" } },
  {
    who: "the person in a Fox terminal",
    env: { T3CODE_THREAD_ID: "thread-1", FOX_TERMINAL_ID: "terminal-1" },
    says: { "t3-started-by-user": "true" },
  },
  { who: "an agent in Fox", env: { T3CODE_THREAD_ID: "thread-1" }, says: undefined },
  { who: "an agent elsewhere", env: { CLAUDECODE: "1" }, says: undefined },
])("start by $who says who asked", ({ env, says }) =>
  Effect.gen(function* () {
    const args = ["start", "--thread", "thread-1", "One"];
    assert.deepStrictEqual((yield* runCli(args, answering(none), env)).headers, says);
  }),
);

it.effect("wait asks again until the wait did not time out", () =>
  Effect.gen(function* () {
    const { error, calls } = yield* runCli(
      ["wait", "swarm-1", "--any"],
      answering({ ...none, timedOut: true }, { ...none, timedOut: false }),
    );
    assert.isUndefined(error);
    const wait = { action: "wait", group: "swarm-1", until: "any" };
    assert.deepStrictEqual(calls, [wait, wait]);

    const all = yield* runCli(["wait", "swarm-1"], answering(none));
    assert.isUndefined(all.error);
    assert.deepStrictEqual(all.calls, [{ ...wait, until: "all" }]);
  }),
);

it.effect("stop tells a worker from a group by its id", () =>
  Effect.gen(function* () {
    const worker = yield* runCli(["stop", "worker-1"], answering(none));
    assert.deepStrictEqual(worker.calls, [{ action: "stop", worker: "worker-1" }]);
    const group = yield* runCli(["stop", "swarm-1"], answering(none));
    assert.deepStrictEqual(group.calls, [{ action: "stop", group: "swarm-1" }]);
  }),
);

it.effect("send addresses a worker or a group by its id", () =>
  Effect.gen(function* () {
    const message = "Check the setup guide.";
    const worker = yield* runCli(["send", "worker-1", message], answering({ workers: [] }));
    assert.isUndefined(worker.error);
    assert.deepStrictEqual(worker.calls, [{ action: "send", worker: "worker-1", message }]);
    const group = yield* runCli(["send", "swarm-1", message], answering({ workers: [] }));
    assert.isUndefined(group.error);
    assert.deepStrictEqual(group.calls, [{ action: "send", group: "swarm-1", message }]);
  }),
);

it.effect("list says how many workers run", () =>
  Effect.gen(function* () {
    const { lines } = yield* runCli(["list"], answering({ ...none, running: 3 }));
    assert.include(lines, "3 of 16 workers run now.");
  }),
);

it.effect("lists a worker that waits for an approval, from the answer as the server sends it", () =>
  Effect.gen(function* () {
    const environmentId = EnvironmentId.make("environment-lead");
    const threadId = ThreadId.make("thread-1");
    const swarm: Swarm = {
      swarmId: "swarm-1",
      leadThreadId: threadId,
      environmentId,
      title: "Two tasks",
      createdAt: "2026-06-21T00:00:00.000Z",
      stoppedAt: null,
      waitingFor: null,
      counts: { queued: 0, working: 0, blocked: 1, done: 0, failed: 0, stopped: 0 },
      workers: [
        {
          workerId: "worker-1",
          title: "Fix the parser",
          state: "blocked",
          reason: null,
          depth: 1,
          parentThreadId: threadId,
          environmentId: EnvironmentId.make("environment-other"),
          machine: { label: "Other computer", os: "darwin" },
          pendingRequest: {
            id: RuntimeRequestId.make("request-1"),
            kind: "command",
            createdAt: DateTime.makeUnsafe("2026-06-21T00:01:00.000Z"),
            summary: "git commit",
          },
          threadId: ThreadId.make("thread-2"),
          taskId: null,
          provider: "codex",
          model: null,
          branch: null,
          lastLine: null,
          changedFiles: null,
          createdAt: "2026-06-21T00:00:00.000Z",
          startedAt: null,
          endedAt: null,
        },
      ],
    };
    const { successSchema } = SwarmToolkit.tools.t3_swarm;
    const sent = JSON.parse(
      JSON.stringify(
        yield* Schema.encodeEffect(successSchema)({ swarms: [swarm], running: 1, limit: 4 }),
      ),
    ) as object;
    for (const flags of [[], ["--json"]]) {
      const { error, lines } = yield* runCli(["list", ...flags], answering(sent));
      assert.isUndefined(error);
      assert.include(lines.join("\n"), "blocked");
    }
  }),
);
