import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ServerConfig from "../config.ts";
import { GitVcsDriver, layer } from "../vcs/GitVcsDriver.ts";
import * as GitCopyBack from "./GitCopyBack.ts";

const testLayer = layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "copy-back-" })),
  Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
);

const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = yield* GitVcsDriver;
  const folder = yield* fs.makeTempDirectoryScoped();
  const project = path.join(folder, "project");
  const copy = path.join(folder, "copy");
  const run = (cwd: string, ...args: string[]) =>
    git
      .execute({ operation: "test.copyBack", cwd, args })
      .pipe(Effect.map(({ stdout }) => stdout.trim()));
  const write = (cwd: string, name: string, text: string) =>
    fs.writeFileString(path.join(cwd, name), text);
  const read = (cwd: string, name: string) => fs.readFileString(path.join(cwd, name));
  const commit = (cwd: string, message: string) =>
    run(cwd, "add", "-A").pipe(Effect.andThen(run(cwd, "commit", "-m", message)));
  yield* fs.makeDirectory(project);
  yield* run(project, "init", "-b", "main");
  yield* run(project, "config", "user.name", "Test");
  yield* run(project, "config", "user.email", "test@example.com");
  yield* write(project, "legend.txt", "old\n");
  yield* write(project, "notes.txt", "notes\n");
  yield* commit(project, "Initial");
  yield* run(project, "worktree", "add", "-b", "legend", copy);
  const add = GitCopyBack.add(
    { cwd: copy, expectedBranch: "legend", projectCwd: project },
    Effect.void,
  );
  const undo = (added: { branch: string; before: string; after: string }) =>
    GitCopyBack.undo(
      { cwd: project, expectedBranch: added.branch, before: added.before, after: added.after },
      Effect.void,
    );
  return { fs, project, copy, run, write, read, commit, add, undo };
});

describe("adding a folder copy to its project", () => {
  it.effect("merges beside unsaved work and takes it back", () =>
    Effect.gen(function* () {
      const { project, copy, run, write, read, commit, add, undo } = yield* setup;
      yield* write(copy, "legend.txt", "new\n");
      yield* write(copy, "color.txt", "green\n");
      expect((yield* Effect.result(add))._tag).toBe("Failure");
      yield* commit(copy, "Name the legend");
      yield* write(project, "other.txt", "main moved\n");
      yield* commit(project, "Move main");
      yield* write(project, "notes.txt", "my own words\n");

      const added = yield* add;
      expect(added).toMatchObject({ branch: "main", files: 2, conflicts: [] });
      expect(yield* read(project, "legend.txt")).toBe("new\n");
      expect(yield* read(project, "notes.txt")).toBe("my own words\n");
      expect(yield* run(project, "rev-list", "--count", "--merges", "HEAD")).toBe("1");

      yield* undo(added);
      expect(yield* read(project, "legend.txt")).toBe("old\n");
      expect(yield* read(project, "notes.txt")).toBe("my own words\n");
      expect(yield* run(project, "rev-parse", "HEAD")).toBe(added.before);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("changes nothing on a conflict or over unsaved work", () =>
    Effect.gen(function* () {
      const { project, copy, run, write, read, commit, add } = yield* setup;
      yield* write(copy, "legend.txt", "new\n");
      yield* commit(copy, "Name the legend");
      const start = yield* run(project, "rev-parse", "HEAD");
      yield* write(project, "legend.txt", "typing\n");
      expect((yield* Effect.result(add))._tag).toBe("Failure");
      expect(yield* read(project, "legend.txt")).toBe("typing\n");
      expect(yield* run(project, "rev-parse", "HEAD")).toBe(start);

      yield* commit(project, "Name it differently");
      const head = yield* run(project, "rev-parse", "HEAD");
      expect(yield* add).toMatchObject({ conflicts: ["legend.txt"], files: 0, after: head });
      expect(yield* run(project, "rev-parse", "HEAD")).toBe(head);
      expect(yield* run(project, "status", "--porcelain")).toBe("");
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("undoes nothing after the branch moved", () =>
    Effect.gen(function* () {
      const { project, copy, run, write, commit, add, undo } = yield* setup;
      yield* write(copy, "legend.txt", "new\n");
      yield* commit(copy, "Name the legend");
      const added = yield* add;
      yield* write(project, "later.txt", "later\n");
      yield* commit(project, "Later");
      const head = yield* run(project, "rev-parse", "HEAD");
      expect((yield* Effect.result(undo(added)))._tag).toBe("Failure");
      expect(yield* run(project, "rev-parse", "HEAD")).toBe(head);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("refuses a folder of another repository", () =>
    Effect.gen(function* () {
      const { fs, project, run } = yield* setup;
      const other = yield* fs.makeTempDirectoryScoped();
      yield* run(other, "init", "-b", "main");
      const result = yield* Effect.result(
        GitCopyBack.add({ cwd: other, expectedBranch: "main", projectCwd: project }, Effect.void),
      );
      expect(result._tag).toBe("Failure");
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );
});
