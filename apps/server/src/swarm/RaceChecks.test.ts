import { RunId, NodeId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { ProcessRunner, layer as ProcessRunnerLayer } from "../processRunner.ts";
import type { FoxWorkspace } from "../project/FoxWorkspace.ts";
import { checkRaceResult, recordedRaceChecks } from "./RaceChecks.ts";

const checkout = "/project/racer";
const time = DateTime.makeUnsafe("2026-01-01T00:00:00Z");
const command = (
  overrides: Partial<Extract<OrchestrationV2TurnItem, { type: "command_execution" }>>,
): OrchestrationV2TurnItem => ({
  id: TurnItemId.make("command"),
  threadId: ThreadId.make("racer"),
  runId: RunId.make("run"),
  nodeId: NodeId.make("node"),
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  status: "completed",
  title: null,
  startedAt: time,
  completedAt: time,
  updatedAt: time,
  type: "command_execution",
  input: "npm test",
  output: "# pass 3\n# fail 0",
  ...overrides,
});

it("counts a Codex shell command that changes into the racer checkout", () => {
  const input = `/bin/zsh -lc 'cd "${checkout}" && npm test'`;
  expect(
    recordedRaceChecks([command({ input, cwd: checkout, exitCode: 0 })], checkout, time),
  ).toMatchObject({ checks: "passed", checkCommands: ["npm test"] });
});

it.each(["git status --short", `cd ${checkout} && git status && pwd`])(
  "preserves Codex evidence after %s",
  (input) => {
    const at = DateTime.add(time, { seconds: 1 });
    expect(
      recordedRaceChecks(
        [
          command({ cwd: checkout, exitCode: 0 }),
          command({
            id: TurnItemId.make("status"),
            input,
            cwd: checkout,
            exitCode: 0,
            startedAt: at,
            completedAt: at,
          }),
        ],
        checkout,
        at,
      ),
    ).toMatchObject({ checks: "passed", checkCommands: ["npm test"] });
  },
);

it.each([
  ["Claude Bash", command({})],
  ["DeepSeek shell", command({ title: "Run tests", input: "npm test && git diff --check" })],
])("does not guess the exit code from %s output", (_, item) => {
  expect(recordedRaceChecks([item], checkout, time)).toBeUndefined();
});

it.live("does not run indexed tests for a restricted race", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const cwd = yield* fs.makeTempDirectoryScoped();
    const fox = {
      share: () =>
        Effect.succeed({
          callers: { status: "not_run" },
          tests: { status: "not_run", selected: 1 },
        }),
      inspect: () => Effect.die("Restricted races must not start the indexed test runner"),
    } as unknown as FoxWorkspace["Service"];

    const result = yield* checkRaceResult(fox, cwd, "base", undefined, 1, false);
    expect(result.evidence).toMatchObject({
      checks: "unavailable",
      checkReason: "needs-permission",
    });
  }).pipe(
    Effect.scoped,
    Effect.provide(ProcessRunnerLayer.pipe(Layer.provideMerge(NodeServices.layer))),
  ),
);

it.live("runs the declared test when the only recorded check is lint", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cwd = yield* fs.makeTempDirectoryScoped();
    yield* fs.writeFileString(path.join(cwd, "package.json"), '{"scripts":{"test":"node --test"}}');
    yield* fs.writeFileString(
      path.join(cwd, "sample.test.cjs"),
      'require("node:test")("sample check", () => {});',
    );
    const run = yield* ProcessRunner;
    const calls: Array<unknown> = [];
    const recorded = recordedRaceChecks(
      [command({ input: "npm run lint", cwd, exitCode: 0 })],
      cwd,
      time,
    );
    const result = yield* checkRaceResult(undefined, cwd, "base", recorded, 1, true).pipe(
      Effect.provideService(ProcessRunner, {
        run: (input) => {
          calls.push([input.cwd, input.timeout]);
          return run.run(input);
        },
      }),
    );
    expect(calls).toEqual([[cwd, "15 minutes"]]);
    expect(result.evidence).toMatchObject({ checks: "passed", checkCommands: ["npm test"] });
    expect(result.checkOutput).toContain("sample check");

    yield* fs.writeFileString(
      path.join(cwd, "package.json"),
      JSON.stringify({
        scripts: { test: 'echo "Error: no test specified" && exit 1' },
      }),
    );
    expect(
      (yield* checkRaceResult(undefined, cwd, "base", undefined, 1, true)).evidence,
    ).toMatchObject({ checks: "none", checkReason: "no-test-command" });
  }).pipe(
    Effect.scoped,
    Effect.provide(ProcessRunnerLayer.pipe(Layer.provideMerge(NodeServices.layer))),
  ),
);
