import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ServerConfig from "../config.ts";
import { GitVcsDriver, layer } from "../vcs/GitVcsDriver.ts";
import * as GitCleanUp from "./GitCleanUp.ts";

const testLayer = layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "clean-up-" })),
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
      .execute({ operation: "test.cleanUp", cwd, args })
      .pipe(Effect.map(({ stdout }) => stdout.trim()));
  const write = (cwd: string, name: string, text: string) =>
    fs.writeFileString(path.join(cwd, name), text);
  const commit = (cwd: string, message: string) =>
    run(cwd, "add", "-A").pipe(Effect.andThen(run(cwd, "commit", "-m", message)));
  yield* fs.makeDirectory(project);
  yield* run(project, "init", "-b", "main");
  yield* run(project, "config", "user.name", "Test");
  yield* run(project, "config", "user.email", "test@example.com");
  yield* write(project, "legend.txt", "old\n");
  yield* commit(project, "Initial");
  yield* run(project, "worktree", "add", "-b", "legend", copy);
  yield* write(copy, "legend.txt", "new\n");
  yield* commit(copy, "Name the legend");
  const mergedHead = yield* run(copy, "rev-parse", "HEAD");
  const cleanUp = (
    input: { branch?: string; folder?: string | null; mergedHead?: string } = {},
    used = false,
  ) =>
    GitCleanUp.cleanUp(
      {
        cwd: project,
        branch: "legend",
        baseBranch: "main",
        mergedHead,
        folder: copy,
        chats: [],
        ...input,
      },
      { keepFolder: () => Effect.succeed(used ? "shared" : null), beforeRemoval: Effect.void },
    );
  const branches = run(project, "branch", "--format=%(refname:short)");
  return { fs, project, copy, run, write, commit, mergedHead, cleanUp, branches };
});

describe("cleaning up after a merge", () => {
  it.effect("deletes the branch and its clean copy, and brings the branch back", () =>
    Effect.gen(function* () {
      const { fs, project, copy, run, mergedHead, cleanUp, branches } = yield* setup;
      const done = yield* cleanUp();
      expect(done).toEqual({ commit: mergedHead, upstream: null, folder: true, kept: null });
      expect(yield* fs.exists(copy)).toBe(false);
      expect(yield* branches).toBe("main");
      yield* GitCleanUp.undo({
        cwd: project,
        branch: "legend",
        commit: mergedHead,
        upstream: null,
      });
      expect(yield* run(project, "rev-parse", "legend")).toBe(mergedHead);
      expect((yield* cleanUp({ folder: null })).commit).toBe(mergedHead);
      expect((yield* cleanUp()).commit).toBe(null);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("keeps work that is not committed, not merged or used elsewhere", () =>
    Effect.gen(function* () {
      const { fs, copy, write, commit, cleanUp, branches, run, project } = yield* setup;
      expect((yield* cleanUp({}, true)).kept).toBe("shared");
      expect((yield* cleanUp({ folder: null })).kept).toBe("open");
      yield* write(copy, "color.txt", "green\n");
      expect((yield* cleanUp()).kept).toBe("uncommitted");
      yield* commit(copy, "Add a color");
      expect((yield* cleanUp()).kept).toBe("unmerged");
      expect((yield* cleanUp({ mergedHead: "f".repeat(40) })).kept).toBe("unmerged");
      expect(yield* fs.exists(copy)).toBe(true);
      expect(yield* branches).toBe("legend\nmain");
      yield* run(project, "worktree", "add", "-b", "side", `${copy}-side`);
      yield* run(project, "checkout", "--detach");
      const main = yield* run(project, "rev-parse", "main");
      expect((yield* cleanUp({ branch: "main", mergedHead: main, folder: null })).kept).toBe(
        "base",
      );
    }).pipe(Effect.provide(testLayer)),
  );
});
