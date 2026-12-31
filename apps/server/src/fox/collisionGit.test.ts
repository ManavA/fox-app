import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import { makeHomeGit } from "../home/homeGit.ts";
import { makeCollisionGit } from "./collisionGit.ts";
import { findClashes } from "./collisionGuard.ts";

const testLayer = GitVcsDriver.layer.pipe(
  Layer.provideMerge(VcsProcess.layer),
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
        const start = yield* (yield* makeHomeGit).treeOf(right);
        assert.deepEqual(yield* git.changes(right, base, base, start), {
          changes: [],
          partial: false,
        });
        const leftCode = yield* git.changes(left, base, base);
        const rightCode = yield* git.changes(right, base, base);
        assert.deepEqual(
          findClashes(leftCode.changes, rightCode.changes).map(({ kind, target }) => [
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
        assert.deepEqual(yield* git.changes(left, merged, merged), { changes: [], partial: false });

        const large = paths.join(main, "large.txt");
        yield* fs.writeFileString(large, "a".repeat(60_000));
        yield* run(main, "add", "large.txt");
        yield* run(main, "commit", "-m", "Add large file");
        const largeBase = (yield* run(main, "rev-parse", "HEAD")).stdout.trim();
        yield* fs.writeFileString(large, "b".repeat(60_000));
        yield* fs.writeFileString(paths.join(main, "other.txt"), "another edit");
        const incomplete = yield* git.changes(main, largeBase, largeBase);
        assert.isTrue(incomplete.partial);
        assert.isTrue(incomplete.changes.some(({ path }) => path === "other.txt"));
        yield* fs.writeFileString(large, "a".repeat(60_000));
        assert.isFalse((yield* git.changes(main, largeBase, largeBase)).partial);

        yield* run(main, "switch", "-c", "integration", base);
        yield* run(main, "merge", "--squash", "left");
        yield* fs.writeFileString(paths.join(main, "lib.rs"), rust.replace(" x", " x * 3"));
        yield* run(main, "add", "lib.rs");
        yield* run(main, "commit", "--no-edit");
        const squashed = (yield* run(main, "rev-parse", "HEAD")).stdout.trim();
        assert.deepEqual(yield* git.changes(left, base, squashed), { changes: [], partial: false });
        assert.isNotEmpty((yield* git.changes(right, base, squashed)).changes);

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
        assert.deepEqual(yield* git.changes(left, base, resolved), { changes: [], partial: false });
        assert.deepEqual(yield* git.changes(right, base, resolved), {
          changes: [],
          partial: false,
        });
        yield* fs.writeFileString(paths.join(left, "lib.rs"), rust.replace(" x", " x + 5"));
        assert.isNotEmpty((yield* git.changes(left, base, resolved)).changes);
      }),
    ),
  );
  it.effect("finds a clash again when a chat goes on after its result was added", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const paths = yield* Path.Path;
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const git = yield* makeCollisionGit;
      const tmp = yield* fs.makeTempDirectoryScoped();
      const [main, one, two] = ["main", "one", "two"].map((name) => paths.join(tmp, name));
      yield* fs.makeDirectory(main!);
      const run = (cwd: string, ...args: string[]) =>
        driver
          .execute({ cwd, args, operation: "test.collisionGit" })
          .pipe(Effect.map(({ stdout }) => stdout.trim()));
      const price = (cwd: string, value: number, more = "") =>
        fs.writeFileString(
          paths.join(cwd, "price.js"),
          `${more}export const PRICE = ${value};\nexport const TAX = 1;\n`,
        );
      yield* run(main!, "init", "-b", "main");
      yield* run(main!, "config", "user.name", "Fixture");
      yield* run(main!, "config", "user.email", "fixture@example.invalid");
      yield* price(main!, 4);
      yield* run(main!, "add", ".");
      yield* run(main!, "commit", "-m", "Base");
      const head = yield* run(main!, "rev-parse", "HEAD");
      const start = yield* run(main!, "rev-parse", "HEAD^{tree}");
      yield* run(main!, "worktree", "add", "--detach", one!);
      yield* run(main!, "worktree", "add", "--detach", two!);
      yield* price(two!, 5);
      const clashes = Effect.fnUntraced(function* (base: string) {
        const mine = yield* git.changes(one!, head, head, base);
        const theirs = yield* git.changes(two!, head, head, start);
        return [
          findClashes(mine.changes, theirs.changes).length,
          findClashes(theirs.changes, mine.changes).length,
        ];
      });
      yield* price(one!, 3, "// Lower\n\n");
      assert.deepEqual(yield* clashes(start), [1, 1]);

      yield* run(one!, "add", ".");
      const added = yield* run(one!, "write-tree");
      assert.deepEqual(yield* clashes(added), [0, 0]);
      yield* fs.writeFileString(
        paths.join(one!, "price.js"),
        "// Lower\n\nexport const PRICE = 3;\nexport const TAX = 2;\n",
      );
      assert.deepEqual(yield* clashes(added), [0, 0]);
      yield* price(one!, 2, "// Lower\n\n");
      assert.deepEqual(yield* clashes(added), [1, 1]);
      yield* price(one!, 4, "// Lower\n\n");
      assert.deepEqual(yield* clashes(added), [1, 1]);
    }),
  );
  it.effect("continues through a path list larger than the Git output cap", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const paths = yield* Path.Path;
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const git = yield* makeCollisionGit;
      const cwd = yield* fs.makeTempDirectoryScoped();
      const run = (...args: string[]) =>
        driver.execute({ cwd, args, operation: "test.collisionGit" });
      yield* run("init", "-b", "main");
      yield* run(
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.invalid",
        "commit",
        "--allow-empty",
        "-m",
        "Base",
      );
      const base = (yield* run("rev-parse", "HEAD")).stdout.trim();
      const prefix = Array.from({ length: 4 }, () => "a".repeat(235)).join("/");
      yield* fs.makeDirectory(paths.join(cwd, prefix), { recursive: true });
      yield* Effect.forEach(
        Array.from({ length: 120 }, (_, i) => i),
        (i) => fs.writeFileString(paths.join(cwd, prefix, `file-${i}.txt`), "changed\n"),
        { concurrency: 8, discard: true },
      );
      yield* fs.writeFileString(paths.join(cwd, "z-last.ts"), "export const last = true;\n");
      let page = yield* git.changes(cwd, base, base);
      assert.isTrue(page.partial);
      assert.isFalse(page.changes.some(({ path }) => path === "z-last.ts"));
      for (let pass = 0; pass < 20 && page.partial; pass++) {
        page = yield* git.changes(cwd, base, base);
      }
      assert.isFalse(page.partial);
      assert.isTrue(page.changes.some(({ path }) => path === "z-last.ts"));
      assert.lengthOf(new Set(page.changes.map(({ path }) => path)), 121);
    }),
  );
});
