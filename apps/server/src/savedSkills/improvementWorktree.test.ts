import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ProcessRunner from "../processRunner.ts";
import { makeImprovementWorktrees } from "./improvementWorktree.ts";

it.live.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
  "replays the requested commit without registering worktrees in the source repository",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const repo = path.join(root, "source");
      yield* fs.makeDirectory(repo);
      const runner = yield* ProcessRunner.ProcessRunner;
      const git = (args: string[]) =>
        runner.run({ command: "git", args, cwd: repo }).pipe(
          Effect.map(({ code, stdout, stderr }) => {
            expect(code, stderr).toBe(0);
            return stdout.trim();
          }),
        );
      yield* git(["init", "-q"]);
      const file = path.join(repo, "task.txt");
      yield* fs.writeFileString(file, "at task start");
      yield* git(["add", "."]);
      const commit = [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.test",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-qm",
      ];
      yield* git([...commit, "start"]);
      const start = yield* git(["rev-parse", "HEAD"]);
      yield* fs.writeFileString(file, "current checkout");
      yield* git(["add", "."]);
      yield* git([...commit, "later"]);
      const later = yield* git(["rev-parse", "HEAD"]);
      const before = yield* git(["worktree", "list", "--porcelain"]);
      const trialRoot = path.join(root, "skill-trials");
      const abandoned = path.join(trialRoot, "trial-123xyz");
      const unrelated = path.join(trialRoot, "unrelated");
      yield* fs.makeDirectory(abandoned, { recursive: true });
      yield* fs.makeDirectory(unrelated);
      const worktrees = yield* makeImprovementWorktrees(root);
      expect(yield* fs.exists(abandoned)).toBe(false);
      expect(yield* fs.exists(unrelated)).toBe(true);
      const scratch = yield* worktrees.checkout(repo, start, (checkout) =>
        Effect.gen(function* () {
          expect(yield* fs.readFileString(path.join(checkout, "task.txt"))).toBe("at task start");
          const isolatedGit = (args: string[]) =>
            runner.run({ command: "git", args, cwd: checkout });
          expect((yield* isolatedGit(["cat-file", "-e", later])).code).not.toBe(0);
          expect((yield* isolatedGit(["remote"])).stdout.trim()).toBe("");
          expect((yield* isolatedGit(["reflog", "show"])).stdout.trim()).toBe("");
          yield* fs.writeFileString(path.join(checkout, "task.txt"), "trial edit");
          return checkout;
        }),
      );
      expect(yield* fs.exists(scratch)).toBe(false);
      expect(yield* git(["worktree", "list", "--porcelain"])).toBe(before);
      expect(yield* fs.readFileString(file)).toBe("current checkout");
    }).pipe(
      Effect.scoped,
      Effect.provide(ProcessRunner.layer.pipe(Layer.provideMerge(NodeServices.layer))),
    ),
);
