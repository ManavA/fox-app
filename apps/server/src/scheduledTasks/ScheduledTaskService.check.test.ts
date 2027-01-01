import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ScheduledTaskUpsertInput } from "@t3tools/contracts/scheduledTask";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { describe } from "vite-plus/test";

import {
  makeScheduledTaskServiceLayer,
  makeStubLaunchResult,
} from "../../testkit/ScheduledTaskHarness.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";
import { promptWithCheckOutput, runTaskCheck } from "./scheduledTaskCheck.ts";

const decodeInput = Schema.decodeUnknownEffect(ScheduledTaskUpsertInput);

const task = {
  title: "New failures",
  prompt: "Look at the failures.",
  enabled: true,
  schedule: { type: "interval", everyMs: 600_000 },
  projectId: "project-check",
  workspaceStrategy: { type: "existing_worktree", worktreePath: "/repo" },
  modelSelection: { instanceId: "codex", model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
  gateScript: "list-failures",
};

const withService = <A, E>(
  check: () => { readonly stdout: string; readonly code: number },
  use: (
    service: ScheduledTaskService.ScheduledTaskService["Service"],
    prompts: Effect.Effect<ReadonlyArray<string>>,
  ) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const prompts = yield* Ref.make<ReadonlyArray<string>>([]);
    return yield* Effect.gen(function* () {
      return yield* use(yield* ScheduledTaskService.ScheduledTaskService, Ref.get(prompts));
    }).pipe(
      Effect.provide(
        makeScheduledTaskServiceLayer({
          sql,
          scheduler: {
            register: (name, work) =>
              name !== "scheduled-tasks"
                ? Effect.void
                : Effect.sleep("5 seconds").pipe(
                    Effect.andThen(work),
                    Effect.ignore,
                    Effect.forever,
                    Effect.forkScoped,
                    Effect.asVoid,
                  ),
          },
          processRunner: {
            run: (input) =>
              Effect.sync(() => {
                const { stdout, code } = check();
                input.onStdoutChunk?.(new TextEncoder().encode(stdout));
                return {
                  stdout,
                  stderr: "",
                  code: ChildProcessSpawner.ExitCode(code),
                  timedOut: false,
                  stdoutTruncated: false,
                  stderrTruncated: false,
                  stdoutInvalidUtf8: false,
                  stderrInvalidUtf8: false,
                };
              }),
          },
          decorateLaunch: (real) => ({
            ...real,
            isNonGitProject: () => Effect.succeed(false),
            launch: (input) =>
              Ref.update(prompts, (all) => [...all, input.initialMessage?.text ?? ""]).pipe(
                Effect.as(makeStubLaunchResult(ThreadId.make("thread-check"), input)),
              ),
          }),
        }),
      ),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory));

it.effect("one day of checks starts the agent only when the output changed", () => {
  let hour = 0;
  return withService(
    () => ({ stdout: `failures at ${Math.floor(hour / 6)}`, code: 0 }),
    (service, prompts) =>
      Effect.gen(function* () {
        const { task: saved } = yield* service.upsert(
          yield* decodeInput({ ...task, gateWhen: "changed" }),
        );
        expect(saved.gateWhen).toBe("changed");
        for (; hour < 24; hour += 1) yield* TestClock.adjust("1 hour");
        const started = yield* prompts;
        expect(started).toHaveLength(4);
        expect(started[0]).toBe(
          "Look at the failures.\n\nOutput of the check before this run:\n\n```\n$ list-failures\nfailures at 0\n```",
        );
        const { entries } = yield* service.history({ id: saved.id });
        expect(entries.map(({ kind }) => kind)).toEqual(
          Array.from({ length: 4 }, () => ["nothing_to_do", "started"]).flat(),
        );
        const checks = entries.reduce((sum, { count }) => sum + count, 0);
        expect(checks).toBeGreaterThanOrEqual(143);
      }),
  );
});

it.effect("a check that succeeds starts the agent each time, and trying it starts none", () =>
  withService(
    () => ({ stdout: "same", code: 0 }),
    (service, prompts) =>
      Effect.gen(function* () {
        const input = yield* decodeInput(task);
        const tried = yield* service.tryCheck({
          gateScript: "list-failures",
          projectId: input.projectId,
          workspaceStrategy: input.workspaceStrategy,
        });
        expect(tried).toEqual({
          outcome: "passed",
          detail: null,
          exitCode: 0,
          output: "same",
          outputCut: false,
        });
        expect(yield* prompts).toEqual([]);
        yield* service.upsert(input);
        yield* TestClock.adjust("31 minutes");
        expect(yield* prompts).toHaveLength(3);
      }),
  ),
);

it("adds no output to a command and keeps a fence around ticks", () => {
  const check = { output: "a ```` b", outputCut: true };
  expect(promptWithCheckOutput("/compact", "x", check)).toBe("/compact");
  expect(promptWithCheckOutput("Go", "x", check)).toBe(
    "Go\n\nOutput of the check before this run (start only):\n\n`````\n$ x\na ```` b\n`````",
  );
});

const realCommands = ProcessRunner.layer.pipe(Layer.provideMerge(NodeServices.layer));

describe("real commands", () => {
  const check = (script: string, timeout?: "500 millis") =>
    Effect.gen(function* () {
      const real = yield* ProcessRunner.ProcessRunner;
      const fs = yield* FileSystem.FileSystem;
      const folder = yield* fs.makeTempDirectoryScoped();
      const result = yield* runTaskCheck({
        processRunner: {
          ...real,
          run: (input) => real.run(timeout === undefined ? input : { ...input, timeout }),
        },
        script,
        folder,
        fallbackFolder: undefined,
      });
      return { result, folder };
    });

  it.live("ends a command that hangs, with the program it started", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { result, folder } = yield* check("sleep 300 & echo $! > pid; wait", "500 millis");
      expect(result.outcome).toBe("failed");
      expect(result.detail).toContain("timed out");
      const pid = Number(yield* fs.readFileString(`${folder}/pid`));
      expect(() => process.kill(pid, 0)).toThrow();
    }).pipe(Effect.scoped, Effect.provide(realCommands)),
  );

  it.live("keeps the start of 100 MB and still sees a change at its end", () =>
    Effect.gen(function* () {
      // The same command each time, so only what it prints can differ.
      const print = check(
        "head -c 100000000 /dev/zero | tr '\\0' a; cat /proc/sys/kernel/random/uuid",
      );
      const first = (yield* print).result;
      const second = (yield* print).result;
      expect(first.outcome).toBe("passed");
      expect(first.outputCut).toBe(true);
      expect(first.output.length).toBeLessThanOrEqual(16_384);
      expect(first.printed).not.toBe(second.printed);
    }).pipe(Effect.scoped, Effect.provide(realCommands)),
  );

  it.live("gives a command that asks a question no answer and no wait", () =>
    Effect.gen(function* () {
      const { result } = yield* check('read -r answer || echo "no answer"');
      expect(result).toMatchObject({ outcome: "passed", output: "no answer" });
    }).pipe(Effect.scoped, Effect.provide(realCommands)),
  );

  it.live("shows the error text of a check that fails", () =>
    Effect.gen(function* () {
      const { result } = yield* check("echo broken >&2; exit 3");
      expect(result).toMatchObject({ outcome: "nothing_to_do", exitCode: 3, output: "broken" });
    }).pipe(Effect.scoped, Effect.provide(realCommands)),
  );
});
