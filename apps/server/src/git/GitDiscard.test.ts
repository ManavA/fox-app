import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ServerConfig from "../config.ts";
import { GitVcsDriver, layer } from "../vcs/GitVcsDriver.ts";
import * as GitDiscard from "./GitDiscard.ts";

const testLayer = layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "discard-" })),
  Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
);

const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = yield* GitVcsDriver;
  const cwd = yield* fs.makeTempDirectoryScoped();
  const run = (...args: string[]) =>
    git
      .execute({ operation: "test.discard", cwd, args })
      .pipe(Effect.map(({ stdout }) => stdout.trimEnd()));
  const write = (name: string, text: string) => fs.writeFileString(path.join(cwd, name), text);
  const read = (name: string) => fs.readFileString(path.join(cwd, name));
  const exists = (name: string) => fs.exists(path.join(cwd, name));
  yield* run("init", "-b", "main");
  yield* run("config", "user.name", "Test");
  yield* run("config", "user.email", "test@example.com");
  yield* write("legend.txt", "old\n");
  yield* write("map [1].txt", "map\n");
  yield* write("map 1.txt", "other\n");
  yield* run("add", "-A");
  yield* run("commit", "-m", "Initial");
  const discard = (...paths: string[]) =>
    GitDiscard.discard({ cwd, expectedBranch: "main", paths }, Effect.void);
  const undo = (done: Effect.Success<ReturnType<typeof discard>>) =>
    GitDiscard.undo({ cwd, expectedBranch: "main", files: done.files }, Effect.void);
  return { fs, path, cwd, run, write, read, exists, discard, undo };
});

describe("discarding one file", () => {
  it.effect("brings back staged and unstaged work exactly", () =>
    Effect.gen(function* () {
      const { run, write, read, discard, undo } = yield* setup;
      yield* write("legend.txt", "staged\n");
      yield* run("add", "legend.txt");
      yield* write("legend.txt", "staged\nand more\n");
      yield* write("map 1.txt", "keep me\n");
      const before = yield* run("status", "--porcelain");
      const done = yield* discard("legend.txt");
      expect(yield* read("legend.txt")).toBe("old\n");
      expect(yield* read("map 1.txt")).toBe("keep me\n");
      expect(yield* run("status", "--porcelain")).toBe(' M "map 1.txt"');
      yield* undo(done);
      expect(yield* read("legend.txt")).toBe("staged\nand more\n");
      expect(yield* run("show", ":legend.txt")).toBe("staged");
      expect(yield* run("status", "--porcelain")).toBe(before);
    }).pipe(Effect.provide(testLayer), Effect.scoped),
  );

  it.effect("handles new, removed and moved files and names with brackets", () =>
    Effect.gen(function* () {
      const { fs, path, cwd, run, write, read, exists, discard, undo } = yield* setup;
      yield* fs.makeDirectory(path.join(cwd, "docs"));
      yield* write("docs/new.txt", "new\n");
      yield* fs.remove(path.join(cwd, "legend.txt"));
      yield* write("map [1].txt", "changed\n");
      yield* write("map 1.txt", "changed too\n");
      const before = yield* run("status", "--porcelain", "-uall");
      const fresh = yield* discard("docs/new.txt");
      expect(yield* exists("docs/new.txt")).toBe(false);
      const removed = yield* discard("legend.txt");
      expect(yield* read("legend.txt")).toBe("old\n");
      const odd = yield* discard("map [1].txt");
      expect(yield* read("map [1].txt")).toBe("map\n");
      expect(yield* read("map 1.txt")).toBe("changed too\n");
      yield* undo(odd);
      yield* undo(removed);
      yield* undo(fresh);
      expect(yield* run("status", "--porcelain", "-uall")).toBe(before);
      expect(yield* read("docs/new.txt")).toBe("new\n");

      yield* run("add", "-A");
      yield* run("commit", "-m", "Next");
      yield* run("mv", "map 1.txt", "moved.txt");
      const moved = yield* discard("moved.txt", "map 1.txt");
      expect(yield* run("status", "--porcelain")).toBe("");
      expect(yield* exists("moved.txt")).toBe(false);
      yield* undo(moved);
      expect(yield* run("status", "--porcelain")).toContain("moved.txt");
      expect(yield* exists("map 1.txt")).toBe(false);
    }).pipe(Effect.provide(testLayer), Effect.scoped),
  );

  it.effect("keeps newer work when undo comes too late", () =>
    Effect.gen(function* () {
      const { write, read, discard, undo } = yield* setup;
      yield* write("legend.txt", "mine\n");
      const done = yield* discard("legend.txt");
      yield* write("legend.txt", "newer\n");
      expect((yield* Effect.result(undo(done)))._tag).toBe("Failure");
      expect(yield* read("legend.txt")).toBe("newer\n");
    }).pipe(Effect.provide(testLayer), Effect.scoped),
  );
});
