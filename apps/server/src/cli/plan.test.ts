import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { Plan } from "@t3tools/contracts/commander";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestConsole from "effect/testing/TestConsole";
import * as Command from "effect/cli/Command";

import type { McpToolSession } from "../mcp/AcpMcpStdioBridge.ts";
import {
  makePersistedServerRuntimeState,
  persistServerRuntimeState,
} from "../serverRuntimeState.ts";
import { ThreadToolSessionConnector } from "./thread.ts";
import { planCommand } from "./plan.ts";

const plan: Plan = {
  planId: "plan-1",
  threadId: null,
  state: "on",
  version: 1,
  body: {
    kind: "workflow",
    title: "Write prices",
    order: "parallel",
    steps: [
      {
        id: "write",
        name: "Write",
        project: ProjectId.make("shop"),
        branch: "main",
        task: "Write PRICES.md.",
        agent: { instanceId: ProviderInstanceId.make("codex"), model: "codex-test" },
        mode: "full-access",
        checks: [],
      },
    ],
    limits: { atOnce: 1, minutes: 30, runsPerDay: 4 },
  },
  approved: null,
  look: null,
  runs: [],
  updatedAt: "2027-01-01T00:00:00.000Z",
};

/** Runs `fox-app plan <args>` against a live-looking server whose t3_plan is `call`. */
const runCli = (args: ReadonlyArray<string>, call: McpToolSession["call"]) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-plan-cli-" });
    yield* persistServerRuntimeState({
      path: path.join(baseDir, "userdata", "server-runtime.json"),
      state: yield* makePersistedServerRuntimeState({
        config: { host: "127.0.0.1", devUrl: undefined },
        port: 3_773,
      }),
    });
    const calls: Array<Readonly<Record<string, unknown>>> = [];
    const error = yield* Command.runWith(planCommand, { version: "0.0.0" })([
      ...args,
      "--base-dir",
      baseDir,
    ]).pipe(
      Effect.provideService(ThreadToolSessionConnector, () =>
        Effect.succeed({
          call: (tool, input) => {
            calls.push(input);
            return call(tool, input);
          },
        }),
      ),
      Effect.flip,
      Effect.orElseSucceed(() => undefined),
    );
    return { error, calls, lines: yield* TestConsole.logLines };
  }).pipe(
    Effect.scoped,
    // Not this process's own: a test run inside an agent's thread would answer as that thread.
    Effect.provideService(HostProcess.Environment, {}),
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        NetService.layer,
        ConfigProvider.layer(ConfigProvider.fromEnv({ env: { T3CODE_PORT: "3773" } })),
      ),
    ),
  );

it.effect("start runs a saved plan, and says when Fox asks the person first", () =>
  Effect.gen(function* () {
    const started = yield* runCli(["start", "plan-1"], () =>
      Effect.succeed({ structuredContent: { plan } }),
    );
    assert.isUndefined(started.error);
    assert.deepStrictEqual(started.calls, [{ action: "start", planId: "plan-1" }]);
    assert.notInclude(started.lines.join("\n"), "Not started yet");

    const asked = yield* runCli(["start", "plan-1"], () =>
      Effect.succeed({ structuredContent: { plan: { ...plan, state: "draft", asks: true } } }),
    );
    assert.include(asked.lines.join("\n"), "Not started yet");
  }),
);
