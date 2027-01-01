// oxlint-disable effecttsgo/node-builtin-import -- links, sparse files and raw names on the real disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "./GitVcsDriver.ts";
import { addToList, type IncludedFiles } from "./worktreeInclude.ts";

const layerTest = GitVcsDriver.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "worktree-include-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);
const posix = HostProcess.Platform.defaultValue() !== "win32";

const setup = Effect.fn(function* (files: Record<string, string>) {
  const fs = yield* FileSystem.FileSystem;
  const driver = yield* GitVcsDriver.GitVcsDriver;
  const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "include-" }));
  const cwd = NodePath.join(root, "project");
  const write = (file: string, text: string) => {
    NodeFS.mkdirSync(NodePath.dirname(NodePath.join(cwd, file)), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(cwd, file), text);
  };
  const git = (args: ReadonlyArray<string>, folder = cwd) =>
    driver.execute({ operation: "test", cwd: folder, args }).pipe(Effect.map((r) => r.stdout));
  NodeFS.mkdirSync(cwd);
  yield* git(["init", "-b", "main"]);
  yield* git(["config", "user.email", "test@example.com"]);
  yield* git(["config", "user.name", "Test"]);
  yield* git(["config", "maintenance.auto", "false"]);
  for (const [file, text] of Object.entries(files)) write(file, text);
  const commit = git(["add", "-A"]).pipe(Effect.andThen(git(["commit", "-m", "start"])));
  yield* commit;
  let count = 0;
  const copy = Effect.fn(function* (from = cwd) {
    let included: IncludedFiles | null = null;
    count += 1;
    const target = NodePath.join(root, `copy-${count}`);
    yield* driver.createWorktree(
      { cwd: from, refName: "main", newRefName: `copy-${count}`, path: target },
      {
        submodules: "recursive",
        progress: {
          onIncludedFiles: (result) =>
            Effect.sync(() => {
              included = result;
            }),
        },
      },
    );
    return {
      path: target,
      included: included as IncludedFiles | null,
      has: (file: string) => NodeFS.existsSync(NodePath.join(target, file)),
      read: (file: string) => NodeFS.readFileSync(NodePath.join(target, file), "utf8"),
    };
  });
  return { root, cwd, write, git, commit, copy };
});

it.layer(layerTest)("files a folder copy needs", (it) => {
  it.effect("bring only what the list names and Git ignores", () =>
    Effect.gen(function* () {
      const project = yield* setup({ ".gitignore": ".env*\n*.key\n", "app.ts": "1" });
      project.write(".env", "A=1");
      project.write(".env.local", "B=2");
      project.write("test.key", "k");
      project.write("notes.txt", "not ignored");
      expect((yield* project.copy()).included).toBeNull();
      project.write(".worktreeinclude", "# needed\n.env*\n!.env.local\nnotes.txt\napp.ts\n");
      const copy = yield* project.copy();
      expect(copy.read(".env")).toBe("A=1");
      expect(["test.key", "notes.txt", ".env.local"].filter(copy.has)).toEqual([]);
      expect(copy.included).toEqual({ copied: 1, leftOut: [] });
    }),
  );

  it.effect("follow nested ignore files, negated rules and Windows line ends", () =>
    Effect.gen(function* () {
      const project = yield* setup({
        ".gitignore": "config/*\n!config/shared.json\n",
        "config/shared.json": "{}",
        "deep/.gitignore": "*.local\n!keep.local\n",
        "deep/keep.local": "tracked",
      });
      project.write("config/local.json", "{}");
      project.write("config/other.json", "{}");
      project.write("deep/one/a.local", "a");
      project.write("deep/one/skip.local", "a");
      project.write(
        ".worktreeinclude",
        "\uFEFFconfig/\r\n!/config/other.json\r\n*.local\r\n!skip.local\r\n",
      );
      const copy = yield* project.copy();
      expect(copy.has("config/local.json")).toBe(true);
      expect(copy.has("deep/one/a.local")).toBe(true);
      expect(copy.has("deep/one/skip.local")).toBe(false);
      expect(copy.read("deep/keep.local")).toBe("tracked");
    }),
  );

  it.effect.skipIf(!posix)("keep names with spaces, line breaks and pattern signs", () =>
    Effect.gen(function* () {
      const project = yield* setup({ ".gitignore": "/keys/*\n" });
      const names = ["my key", "two\nlines", "a[1]*?", "#mark", "!bang", "back\\slash", "end  "];
      for (const name of names) project.write(`keys/${name}`, name);
      project.write(".worktreeinclude", "keys/*\n");
      const copy = yield* project.copy();
      for (const name of names) expect(copy.read(`keys/${name}`)).toBe(name);
      NodeFS.rmSync(NodePath.join(project.cwd, ".worktreeinclude"));
      project.write("keys/a1x", "a pattern would match this");
      const exact = names.filter((name) => !name.includes("\n")).map((name) => `keys/${name}`);
      yield* addToList(project.cwd, exact);
      yield* addToList(project.cwd, exact);
      const second = yield* project.copy();
      for (const name of exact) expect(second.has(name)).toBe(true);
      expect(second.has("keys/a1x")).toBe(false);
      expect(
        NodeFS.readFileSync(NodePath.join(project.cwd, ".worktreeinclude"), "utf8").split("\n"),
      ).toHaveLength(exact.length + 1);
    }),
  );

  it.effect.skipIf(!posix)("bring links without sharing a folder", () =>
    Effect.gen(function* () {
      const project = yield* setup({
        ".gitignore": "node_modules\nlinks/\n.env\n",
        "packages/one/index.js": "one",
      });
      const at = (file: string) => NodePath.join(project.cwd, file);
      NodeFS.mkdirSync(NodePath.join(project.root, "shared/deps"), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(project.root, "shared/env"), "S=1");
      NodeFS.symlinkSync("../shared/env", at(".env"));
      project.write("node_modules/.store/a/index.js", "a");
      NodeFS.symlinkSync(".store/a", at("node_modules/a"));
      NodeFS.symlinkSync("../packages/one", at("node_modules/one"));
      NodeFS.symlinkSync(at("node_modules/.store/a"), at("node_modules/absolute"));
      NodeFS.mkdirSync(at("links"));
      NodeFS.symlinkSync(NodePath.join(project.root, "shared/deps"), at("links/deps"));
      NodeFS.symlinkSync("missing", at("links/gone"));
      project.write(".worktreeinclude", "node_modules\n.env\nlinks/*\n");
      const copy = yield* project.copy();
      const real = (file: string) => NodeFS.realpathSync(NodePath.join(copy.path, file));
      expect(copy.read(".env")).toBe("S=1");
      expect(NodeFS.lstatSync(NodePath.join(copy.path, ".env")).isSymbolicLink()).toBe(false);
      expect(real("node_modules/a")).toBe(NodePath.join(copy.path, "node_modules/.store/a"));
      expect(real("node_modules/one")).toBe(NodePath.join(copy.path, "packages/one"));
      expect(real("node_modules/absolute")).toBe(NodePath.join(copy.path, "node_modules/.store/a"));
      expect(copy.has("links/deps")).toBe(false);
      expect(copy.included?.leftOut).toContainEqual({ path: "links/deps", bytes: null });
      NodeFS.writeFileSync(NodePath.join(copy.path, "node_modules/a/index.js"), "changed");
      expect(NodeFS.readFileSync(at("node_modules/a/index.js"), "utf8")).toBe("a");
    }),
  );

  it.effect.skipIf(!posix)("never write through a link that the branch holds", () =>
    Effect.gen(function* () {
      const project = yield* setup({ ".gitignore": "config/local\n", "config/a": "a" });
      const outside = NodePath.join(project.root, "outside");
      NodeFS.mkdirSync(outside);
      yield* project.git(["checkout", "-b", "linked"]);
      yield* project.git(["rm", "-r", "config"]);
      NodeFS.symlinkSync(outside, NodePath.join(project.cwd, "config"));
      yield* project.commit;
      yield* project.git(["branch", "-f", "main", "linked"]).pipe(Effect.ignore);
      yield* project.git(["checkout", "-B", "work", "main~1"]).pipe(Effect.ignore);
      yield* project.git(["branch", "-f", "main", "linked"]);
      project.write("config/local", "secret");
      project.write(".worktreeinclude", "config/local\n");
      const copy = yield* project.copy();
      expect(NodeFS.readdirSync(outside)).toEqual([]);
      expect(copy.included?.leftOut).toEqual([{ path: "config/local", bytes: null }]);
    }),
  );

  it.effect.skipIf(!posix)("never write through a link deeper in a listed folder", () =>
    Effect.gen(function* () {
      const project = yield* setup({ ".gitignore": "secret.*\nkeys/\n", "local/a": "a" });
      const outside = NodePath.join(project.root, "outside");
      NodeFS.mkdirSync(outside);
      yield* project.git(["checkout", "-b", "linked"]);
      NodeFS.symlinkSync(outside, NodePath.join(project.cwd, "local/keys"));
      yield* project.git(["add", "-f", "local/keys"]);
      yield* project.git(["rm", "--cached", "local/a"]);
      yield* project.git(["commit", "-m", "link"]);
      yield* project.git(["checkout", "-f", "-B", "work", "main"]);
      yield* project.git(["branch", "-f", "main", "linked"]);
      yield* project.git(["rm", "-r", "--cached", "local"]);
      NodeFS.writeFileSync(NodePath.join(project.cwd, ".gitignore"), "local/\n");
      project.write("local/keys/secret.key", "secret");
      project.write("local/keys/more/secret.key", "secret");
      NodeFS.symlinkSync("secret.key", NodePath.join(project.cwd, "local/keys/link"));
      project.write("local/b", "b");
      project.write(".worktreeinclude", "local/\n");
      const copy = yield* project.copy();
      expect(NodeFS.readdirSync(outside)).toEqual([]);
      expect(copy.read("local/b")).toBe("b");
      expect(copy.included?.leftOut).toEqual([{ path: "local/keys/", bytes: null }]);
    }),
  );

  it.effect.skipIf(!posix)("bring a link to a link in any order", () =>
    Effect.gen(function* () {
      const project = yield* setup({ ".gitignore": "tool/\n" });
      project.write("tool/v2/run.js", "run");
      const at = (file: string) => NodePath.join(project.cwd, "tool", file);
      NodeFS.symlinkSync("v2", at("m"));
      NodeFS.symlinkSync("m", at("a"));
      NodeFS.symlinkSync("m", at("z"));
      NodeFS.symlinkSync("z", at("b"));
      project.write(".worktreeinclude", "tool/\n");
      const copy = yield* project.copy();
      for (const name of ["a", "b", "m", "z"]) expect(copy.read(`tool/${name}/run.js`)).toBe("run");
      expect(copy.included?.leftOut).toEqual([]);
    }),
  );

  it.effect("ask before a folder above 200 MB and keep the yes", () =>
    Effect.gen(function* () {
      const project = yield* setup({ ".gitignore": "models/\n" });
      project.write("models/big.bin", "");
      NodeFS.truncateSync(NodePath.join(project.cwd, "models/big.bin"), 201 * 1024 * 1024);
      project.write(".worktreeinclude", "models/\n");
      const first = yield* project.copy();
      expect(first.has("models")).toBe(false);
      expect(first.included).toEqual({
        copied: 0,
        leftOut: [{ path: "models/", bytes: 201 * 1024 * 1024 }],
      });
      yield* project.git(["config", "--add", "t3.copyLarge", "models/"]);
      expect((yield* project.copy()).has("models/big.bin")).toBe(true);
    }),
  );

  it.effect("leave submodules and other checkouts inside the project alone", () =>
    Effect.gen(function* () {
      const project = yield* setup({ ".gitignore": ".env\nvendor/\n" });
      const library = yield* setup({ ".gitignore": ".env\n", "lib.ts": "1" });
      yield* project.git([
        "-c",
        "protocol.file.allow=always",
        "submodule",
        "add",
        library.cwd,
        "lib",
      ]);
      yield* project.commit;
      yield* library.git(["worktree", "add", NodePath.join(project.cwd, "vendor/lib")]);
      project.write(".env", "A=1");
      project.write("lib/.env", "L=1");
      project.write(".worktreeinclude", ".env\nvendor/\n");
      const copy = yield* project.copy();
      expect(copy.read(".env")).toBe("A=1");
      expect(copy.has("lib/.env")).toBe(false);
      expect(copy.has("vendor/lib/.git")).toBe(false);
      expect(copy.included?.leftOut).toEqual([{ path: "vendor/", bytes: null }]);
    }),
  );

  it.effect("read the list of a project in a subfolder", () =>
    Effect.gen(function* () {
      const project = yield* setup({ ".gitignore": ".env\n", "apps/one/a.ts": "1" });
      for (const folder of ["", "apps/one/", "apps/one/deep/", "apps/two/"])
        project.write(`${folder}.env`, folder);
      project.write("apps/one/.worktreeinclude", "/.env\n");
      const top = yield* project.copy(NodePath.join(project.cwd, "apps/one"));
      expect(["apps/one/.env", ".env", "apps/one/deep/.env"].filter(top.has)).toEqual([
        "apps/one/.env",
      ]);
      project.write("apps/one/.worktreeinclude", ".env\n");
      const any = yield* project.copy(NodePath.join(project.cwd, "apps/one"));
      expect(
        ["apps/one/.env", "apps/one/deep/.env", ".env", "apps/two/.env"].filter(any.has),
      ).toEqual(["apps/one/.env", "apps/one/deep/.env"]);
    }),
  );
});
