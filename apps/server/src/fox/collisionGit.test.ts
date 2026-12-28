import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { makeCollisionGit } from "./collisionGit.ts";
import { findClashes } from "./collisionGuard.ts";

const testLayer = GitVcsDriver.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "collision-git-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.layer(testLayer)("collision guard with worktrees", (it) => {
  it.effect("checks committed, dirty, new and merged TypeScript and Rust changes", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const paths = yield* Path.Path;
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const git = yield* makeCollisionGit;
        const tmp = yield* fs.makeTempDirectoryScoped();
        const main = paths.join(tmp, "main");
        const left = paths.join(tmp, "left");
        const right = paths.join(tmp, "right");
        yield* fs.makeDirectory(main);
        const run = (cwd: string, ...args: string[]) =>
          driver.execute({ cwd, args, operation: "test.collisionGit" });
        yield* run(main, "init", "-b", "main");
        yield* run(main, "config", "user.name", "Fixture");
        yield* run(main, "config", "user.email", "fixture@example.invalid");
        const ts = "export function value(x: number) {\n  return x;\n}\n";
        const rust = "pub fn value(x: i32) -> i32 {\n    x\n}\n";
        yield* fs.writeFileString(paths.join(main, "main.ts"), ts);
        yield* fs.writeFileString(paths.join(main, "lib.rs"), rust);
        yield* run(main, "add", ".");
        yield* run(main, "commit", "-m", "Base");
        const base = (yield* run(main, "rev-parse", "HEAD")).stdout.trim();
        yield* run(main, "worktree", "add", "-b", "left", left);
        yield* run(main, "worktree", "add", "-b", "right", right);
        const leftTree = yield* git.identify(left);
        const rightTree = yield* git.identify(right);
        assert.isDefined(leftTree);
        assert.equal(leftTree?.common, rightTree?.common);
        assert.notEqual(leftTree?.root, rightTree?.root);

        yield* fs.writeFileString(
          paths.join(left, "main.ts"),
          ts.replace("x: number", "x: number, y: number"),
        );
        yield* fs.writeFileString(paths.join(left, "lib.rs"), rust.replace("    x", "    x + 1"));
        yield* run(left, "commit", "-am", "Change worker functions");
        yield* fs.writeFileString(paths.join(right, "lib.rs"), rust.replace("    x", "    x + 2"));
        yield* fs.writeFileString(
          paths.join(right, "caller.ts"),
          "import { value } from './main';\nexport function run() { return value(1); }\n",
        );
        const leftCode = yield* git.changes(left, base, base);
        const rightCode = yield* git.changes(right, base, base);
        assert.deepEqual(
          findClashes(leftCode, rightCode).map(({ kind, target }) => [
            kind,
            target.path,
            target.symbol,
          ]),
          [
            ["both", "lib.rs", "value"],
            ["caller", "main.ts", "value"],
          ],
        );

        yield* run(main, "merge", "--ff-only", "left");
        const merged = (yield* run(main, "rev-parse", "HEAD")).stdout.trim();
        assert.deepEqual(yield* git.changes(left, merged, merged), []);

        yield* run(main, "switch", "-c", "integration", base);
        yield* run(main, "merge", "--squash", "left");
        yield* fs.writeFileString(paths.join(main, "lib.rs"), rust.replace(" x", " x * 3"));
        yield* run(main, "add", "lib.rs");
        yield* run(main, "commit", "--no-edit");
        const squashed = (yield* run(main, "rev-parse", "HEAD")).stdout.trim();
        assert.deepEqual(yield* git.changes(left, base, squashed), []);
        assert.isNotEmpty(yield* git.changes(right, base, squashed));

        yield* run(right, "add", ".");
        yield* run(right, "commit", "-m", "Change other worker functions");
        yield* driver.execute({
          cwd: main,
          args: ["merge", "--squash", "right"],
          operation: "test.collisionGit",
          allowNonZeroExit: true,
        });
        yield* fs.writeFileString(paths.join(main, "lib.rs"), rust.replace(" x", " x * 4"));
        yield* run(main, "add", ".");
        yield* run(main, "commit", "--no-edit");
        const resolved = (yield* run(main, "rev-parse", "HEAD")).stdout.trim();
        assert.deepEqual(yield* git.changes(left, base, resolved), []);
        assert.deepEqual(yield* git.changes(right, base, resolved), []);
        yield* fs.writeFileString(paths.join(left, "lib.rs"), rust.replace(" x", " x + 5"));
        assert.isNotEmpty(yield* git.changes(left, base, resolved));
      }),
    ),
  );
});
