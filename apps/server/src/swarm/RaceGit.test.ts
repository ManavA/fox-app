import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { describe, expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Layer from "effect/Layer";
import * as ServerConfig from "../config.ts";
import { GitVcsDriver, layer } from "../vcs/GitVcsDriver.ts";
import { makeRaceGit } from "./RaceGit.ts";

const testLayer = layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "race-git-" })),
  Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
);

describe("keeping a race result", () => {
  it.effect(
    "keeps committed, unstaged and untracked work and undoes it without moving the branch",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const git = yield* GitVcsDriver;
        const folder = yield* fs.makeTempDirectoryScoped();
        const lead = path.join(folder, "lead");
        const worker = path.join(folder, "worker");
        const run = (cwd: string, ...args: string[]) =>
          git.execute({ operation: "test.race", cwd, args });
        yield* fs.makeDirectory(lead);
        yield* run(lead, "init");
        yield* fs.writeFileString(path.join(lead, "task.txt"), "old\n");
        yield* run(lead, "add", ".");
        yield* run(
          lead,
          "-c",
          "user.name=Test",
          "-c",
          "user.email=test@example.com",
          "commit",
          "-m",
          "Initial",
        );
        const race = yield* makeRaceGit;
        const base = yield* race.cleanBase(lead);
        yield* run(lead, "worktree", "add", "--detach", worker, base);
        yield* fs.writeFileString(path.join(worker, "task.txt"), "fixed\n");
        yield* run(
          worker,
          "-c",
          "user.name=Test",
          "-c",
          "user.email=test@example.com",
          "commit",
          "-am",
          "Fix",
        );
        yield* fs.writeFileString(path.join(worker, "task.txt"), "fixed\nextra\n");
        yield* fs.writeFile(path.join(worker, "new.bin"), new Uint8Array([0, 255, 42]));

        const result = yield* race.snapshot(worker, base);
        expect(result.files).toBe(2);
        expect(result.lines).toBe(3);
        yield* fs.writeFileString(path.join(lead, "task.txt"), "my own edit\n");
        expect((yield* Effect.result(race.keep(lead, base, result.tree)))._tag).toBe("Failure");
        yield* fs.writeFileString(path.join(lead, "task.txt"), "old\n");

        yield* race.keep(lead, base, result.tree);
        expect(yield* fs.readFileString(path.join(lead, "task.txt"))).toBe("fixed\nextra\n");
        expect(Array.from(yield* fs.readFile(path.join(lead, "new.bin")))).toEqual([0, 255, 42]);
        yield* fs.writeFileString(path.join(lead, "task.txt"), "edited after keep\n");
        expect((yield* Effect.result(race.undo(lead, base, result.tree)))._tag).toBe("Failure");
        yield* fs.writeFileString(path.join(lead, "task.txt"), "fixed\nextra\n");

        yield* race.undo(lead, base, result.tree);
        expect(yield* race.cleanBase(lead)).toBe(base);
        expect(yield* fs.exists(path.join(lead, "new.bin"))).toBe(false);

        yield* race.keep(lead, base, result.tree);
        yield* run(lead, "add", ".");
        yield* run(
          lead,
          "-c",
          "user.name=Test",
          "-c",
          "user.email=test@example.com",
          "commit",
          "-m",
          "Accept the result",
        );
        const committed = yield* race.cleanBase(lead);
        expect((yield* Effect.result(race.undo(lead, base, result.tree)))._tag).toBe("Failure");
        expect(yield* race.cleanBase(lead)).toBe(committed);
        expect(yield* fs.readFileString(path.join(lead, "task.txt"))).toBe("fixed\nextra\n");
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );
});
