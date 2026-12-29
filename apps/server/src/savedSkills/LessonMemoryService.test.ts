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
