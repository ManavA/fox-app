import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as SavedPrompts from "./SavedPrompts.ts";

const projectId = ProjectId.make("project:one");

const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
  const project = path.join(root, "repo");
  yield* fs.makeDirectory(project);
  const context = yield* Layer.build(
    SavedPrompts.layer.pipe(
      Layer.provide(
        Layer.succeed(ProjectService.ProjectService, {
          getById: (id: ProjectId) =>
            Effect.succeed(
              id === projectId ? Option.some({ workspaceRoot: project }) : Option.none(),
            ),
        } as never),
      ),
      Layer.provide(ServerConfig.layerTest(root, path.join(root, "state"))),
      Layer.provideMerge(NodeServices.layer),
    ),
  );
  return { fs, path, root, project, prompts: Context.get(context, SavedPrompts.SavedPrompts) };
});

const run = <A, E>(
  effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | import("effect/Scope").Scope>,
) => effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.live("keeps a prompt for all projects, for one, or in the repository", () =>
  run(
    Effect.gen(function* () {
      const { fs, project, prompts } = yield* setup;
      for (const place of ["all", "project", "shared"] as const) {
        const saved = yield* prompts.save({
          projectId,
          prompt: { place, name: `fix-${place}`, text: "Fix {file}\n" },
          replaces: null,
        });
        expect(saved).toEqual({ _tag: "Saved" });
      }
      expect(yield* fs.readFileString(`${project}/.fox/prompts/fix-shared.md`)).toBe(
        "Fix {file}\n",
      );
      expect((yield* prompts.list({ projectId })).map(({ name }) => name)).toEqual([
        "fix-project",
        "fix-shared",
        "fix-all",
      ]);
      expect((yield* prompts.list({ projectId: null })).map(({ name }) => name)).toEqual([
        "fix-all",
      ]);
      yield* prompts.remove({ projectId, place: "shared", name: "fix-shared" });
      expect(yield* prompts.list({ projectId })).toHaveLength(2);
    }),
  ),
);

it.live("replaces a prompt only when the person saw its present text", () =>
  run(
    Effect.gen(function* () {
      const { prompts } = yield* setup;
      const save = (text: string, replaces: string | null) =>
        prompts.save({ projectId: null, prompt: { place: "all", name: "go", text }, replaces });
      yield* save("first", null);
      expect(yield* save("second", null)).toEqual({ _tag: "Exists", text: "first" });
      expect(yield* save("second", "older")).toEqual({ _tag: "Exists", text: "first" });
      expect(yield* save("second", "first")).toEqual({ _tag: "Saved" });
      expect(yield* prompts.list({ projectId: null })).toEqual([
        { place: "all", name: "go", text: "second" },
      ]);
    }),
  ),
);

it.live("reads nothing through links that lead out of the repository", () =>
  run(
    Effect.gen(function* () {
      const { fs, project, root, prompts } = yield* setup;
      yield* fs.writeFileString(`${root}/private.md`, "secret");
      yield* fs.makeDirectory(`${project}/.fox/prompts`, { recursive: true });
      yield* fs.symlink(`${root}/private.md`, `${project}/.fox/prompts/linked.md`);
      yield* fs.writeFileString(`${project}/.fox/prompts/own.md`, "own");
      yield* fs.writeFileString(`${project}/.fox/prompts/not a name.md`, "no");
      yield* fs.writeFileString(`${project}/.fox/prompts/huge.md`, "a".repeat(300_000));
      expect((yield* prompts.list({ projectId })).map(({ name }) => name)).toEqual(["own"]);

      yield* fs.remove(`${project}/.fox`, { recursive: true });
      yield* fs.makeDirectory(`${root}/outside/prompts`, { recursive: true });
      yield* fs.writeFileString(`${root}/outside/prompts/away.md`, "away");
      yield* fs.symlink(`${root}/outside`, `${project}/.fox`);
      expect(yield* prompts.list({ projectId })).toEqual([]);
      const error = yield* prompts
        .save({ projectId, prompt: { place: "shared", name: "new", text: "x" }, replaces: null })
        .pipe(Effect.flip);
      expect(error.reason).toBe("outside-project");
      expect(yield* fs.exists(`${root}/outside/prompts/new.md`)).toBe(false);
    }),
  ),
);
