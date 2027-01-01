import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import { DecisionEngine } from "../decisionEngine/DecisionEngine.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import { layer, LessonMemoryService } from "./LessonMemoryService.ts";

const projectId = ProjectId.make("project");
const threadId = ThreadId.make("source");
const command = "node --test tests/release.test.mjs";
const text = `If ${command} fails, fix the reported error before running it again.`;
const id = "abc123456789012345678901";
// A ledger as the previous release wrote it: the rule reached agents and fox-db without a test.
const earlier = {
  lessons: [
    {
      id,
      projectId,
      text,
      command,
      sources: [
        {
          threadId,
          runId: "run",
          evidenceId: "check",
          link: "https://app.t3.codes/threads/environment/source",
        },
      ],
      writer: "fixed",
      createdAt: 0,
      seenAt: 0,
      samples: [],
      effect: "insufficient",
      disabled: false,
      note: "g:1a",
    },
  ],
  removed: [],
  observations: [],
  date: -1,
  attempts: 0,
};

it.effect("gives no rule before the person turns it on, and Undo removes it everywhere", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const config = ServerConfig.layerTest(root, path.join(root, "state"));
    const { stateDir } = yield* ServerConfig.ServerConfig.pipe(Effect.provide(config));
    const file = path.join(stateDir, "learning-lessons.json");
    yield* fs.writeFileString(file, JSON.stringify(earlier));

    let foxdb = false;
    const notes = new Set(["g:1a"]);
    const host = {
      prepare: () => Effect.die("An untested rule must stay out of fox-db."),
      remove: (_project: string, note: string) =>
        Effect.sync(() => {
          if (foxdb) notes.delete(note);
          return foxdb;
        }),
    };
    yield* Effect.gen(function* () {
      const lessons = yield* LessonMemoryService;
      yield* lessons.enable(true);
      const hints = (run: string) =>
        lessons.hints({ projectId, threadId, runId: RunId.make(run), prompt: `Fix ${command}` });
      const row = lessons.lessons.pipe(Effect.map(([lesson]) => lesson));

      expect(yield* hints("first")).toEqual([]);
      expect(yield* fs.readFileString(file)).not.toContain("app.t3.codes");
      yield* lessons.sync(host);
      expect(yield* row).toMatchObject({ on: false, removing: true });

      yield* lessons.act(id, "use");
      let given: ReadonlyArray<{ readonly text: string }> = [];
      for (let run = 0; run < 40 && given.length === 0; run++) given = yield* hints(`chat-${run}`);
      expect(given[0]?.text).toContain("Not tested");
      expect(given[0]?.text).toContain(text);

      yield* lessons.observe(
        {
          projectId,
          threadId,
          runId: RunId.make("chat-0"),
          undone: false,
          checks: [
            { command, firstFailed: true, failures: 1, recovered: true, evidenceId: "chat-0" },
          ],
        },
        Effect.undefined,
        Effect.succeed(true),
      );
      const { given: used, heldOut } = (yield* row)!.uses;
      expect(used + heldOut).toBe(1);

      yield* lessons.act(id, "disable");
      for (let run = 0; run < 40; run++) expect(yield* hints(`chat-${run}`)).toEqual([]);

      yield* lessons.observe(
        {
          projectId,
          threadId,
          runId: RunId.make("again"),
          undone: false,
          checks: [
            { command, firstFailed: true, failures: 2, recovered: true, evidenceId: "again" },
          ],
        },
        Effect.undefined,
        Effect.succeed(true),
      );
      expect(yield* lessons.lessons).toHaveLength(1);
      expect(yield* row).toMatchObject({ on: false, disabled: true });

      foxdb = true;
      yield* lessons.retry;
      yield* lessons.sync(host);
      expect(notes.size).toBe(0);
      expect(yield* row).toMatchObject({ removing: false });
    }).pipe(
      Effect.provide(
        layer.pipe(
          Layer.provide(config),
          Layer.provide(Layer.succeed(HostProcess.Environment, { FOX_LEARNING_MODEL_URL: "off" })),
        ),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("turning lesson memory off discards a hint already being classified", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const config = ServerConfig.layerTest(root, path.join(root, "state"));
    const { stateDir } = yield* ServerConfig.ServerConfig.pipe(Effect.provide(config));
    const now = yield* Clock.currentTimeMillis;
    yield* fs.writeFileString(
      path.join(stateDir, "learning-lessons.json"),
      JSON.stringify({
        ...earlier,
        lessons: earlier.lessons.map((lesson) => ({ ...lesson, on: true, seenAt: now })),
      }),
    );
    const called = yield* Deferred.make<void>();
    const complete = yield* Deferred.make<void>();
    // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Hold inference while the real memory service changes settings.
    const engine = Layer.succeed(DecisionEngine, {
      revision: Effect.succeed(0),
      generateText: async () => {
        throw new Error("unexpected text generation");
      },
      decide: () =>
        Deferred.succeed(called, undefined).pipe(
          Effect.andThen(Deferred.await(complete)),
          Effect.as({ choice: "relevant", confidence: 0.99, by: "model" }),
        ),
      chooseName: () => Effect.die("unexpected search"),
      status: () => Effect.die("unexpected status request"),
      act: () => Effect.die("unexpected settings request"),
    });
    const random = Math.random;
    Math.random = () => 0.9;
    try {
      yield* Effect.gen(function* () {
        const service = yield* LessonMemoryService;
        yield* service.enable(true);
        const hints = yield* Effect.forkScoped(
          service.hints({
            projectId,
            threadId,
            runId: RunId.make("pending"),
            prompt: `Fix ${command}`,
          }),
        );
        yield* Deferred.await(called);
        yield* service.enable(false);
        yield* Deferred.succeed(complete, undefined);
        expect(yield* Fiber.join(hints)).toEqual([]);
      }).pipe(
        Effect.provide(
          layer.pipe(
            Layer.provide(config),
            Layer.provide(engine),
            Layer.provide(
              Layer.succeed(HostProcess.Environment, { FOX_LEARNING_MODEL_URL: "off" }),
            ),
          ),
        ),
      );
    } finally {
      Math.random = random;
    }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
