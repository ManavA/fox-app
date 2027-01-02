// oxlint-disable effecttsgo/node-builtin-import -- the test compares modes and links as they are on disk
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as NodeFSP from "node:fs/promises";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as Scope from "effect/Scope";

import * as ServerConfig from "../config.ts";
import { GitVcsDriver, layer } from "../vcs/GitVcsDriver.ts";
import { makeHomeGit } from "./homeGit.ts";

// The shared test setup hides executable bits from Git.
for (const [name, value] of Object.entries(process.env)) {
  if (value === "core.filemode") process.env[name.replace("KEY", "VALUE")] = "true";
}

const testLayer = layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "home-git-" })),
  Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
);

const NUMBERS = `${Array.from({ length: 40 }, (_, at) => `line ${at + 1}`).join("\n")}\n`;
const changed = (text: string, ...lines: ReadonlyArray<readonly [number, string]>) =>
  lines.reduce((all, [at, to]) => all.replace(new RegExp(`^line ${at}$`, "m"), to), text);

const setup = Effect.fnUntraced(function* (options: { readonly unborn?: boolean } = {}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const driver = yield* GitVcsDriver;
  const folder = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "home-" }));
  const project = path.join(folder, "project");
  const copy = path.join(folder, "copy");
  yield* fs.makeDirectory(project);
  const git = (cwd: string, ...args: string[]) =>
    driver
      .execute({ operation: "test.home", cwd, args, maxOutputBytes: Infinity })
      .pipe(Effect.map(({ stdout }) => stdout));
  const put = (cwd: string, file: string, text: string | Uint8Array) =>
    Effect.gen(function* () {
      yield* fs.makeDirectory(path.dirname(path.join(cwd, file)), { recursive: true });
      yield* typeof text === "string"
        ? fs.writeFileString(path.join(cwd, file), text)
        : fs.writeFile(path.join(cwd, file), text);
    });
  const get = (cwd: string, file: string) => fs.readFileString(path.join(cwd, file));
  yield* git(project, "init", "-b", "main");
  yield* git(project, "config", "user.name", "Test");
  yield* git(project, "config", "user.email", "test@example.com");
  yield* git(project, "config", "core.autocrlf", "false");
  yield* put(project, "a.txt", NUMBERS);
  yield* put(project, "b.txt", NUMBERS);
  yield* put(project, "deep/er/c.txt", NUMBERS);
  yield* put(project, "run.sh", "#!/bin/sh\n");
  yield* put(project, "pic.bin", new Uint8Array([0, 1, 2, 255]));
  yield* put(project, "win.txt", "one\r\ntwo\r\n");
  yield* put(project, ".gitignore", "ignored/\n*.log\n");
  yield* Effect.promise(() => NodeFSP.symlink("a.txt", path.join(project, "link")));
  if (options.unborn !== true) {
    yield* git(project, "add", ".");
    yield* git(project, "commit", "-m", "Initial");
  }
  const home = yield* makeHomeGit;

  const files = Effect.promise(async () => {
    const all: Record<string, string> = {};
    for (const entry of await NodeFSP.readdir(project, { recursive: true, withFileTypes: true })) {
      const full = path.join(entry.parentPath, entry.name);
      const name = path.relative(project, full);
      if (name === ".git" || name.startsWith(`.git${path.sep}`) || entry.isDirectory()) continue;
      const stat = await NodeFSP.lstat(full);
      all[name] = entry.isSymbolicLink()
        ? `link ${await NodeFSP.readlink(full)}`
        : `${(stat.mode & 0o7777).toString(8)} ${(await NodeFSP.readFile(full)).toString("base64")}`;
    }
    return all;
  });
  /** All that belongs to the person: files with modes, index, stash, refs and what is under way. */
  const state = Effect.gen(function* () {
    return {
      files: yield* files,
      index: yield* git(project, "ls-files", "--stage", "--debug").pipe(
        Effect.map((text) => text.split("\n").filter((row) => !/^ {2}/.test(row))),
      ),
      status: yield* git(project, "status", "--porcelain=v2", "--branch"),
      refs: (yield* git(project, "for-each-ref", "--format=%(refname) %(objectname)"))
        .split("\n")
        .filter((ref) => !ref.startsWith("refs/fox/")),
      stash: yield* git(project, "stash", "list", "--format=%H"),
    };
  });
  /** A copy of the folder as it is, as a chat gets it. */
  const start = Effect.gen(function* () {
    const snapshot = yield* home.present(project, "start/test");
    yield* git(
      project,
      "worktree",
      "add",
      "--detach",
      "--no-checkout",
      copy,
      snapshot.head ?? snapshot.commit,
    );
    yield* home.startFrom(copy, snapshot.commit);
    return snapshot.tree;
  });
  const add = (base: string, kind: "changes" | "commit" = "changes") =>
    Effect.gen(function* () {
      const result = yield* home.treeOf(copy);
      const operation = yield* home.prepareAdd({
        cwd: project,
        base,
        result,
        kind,
        message: "Add the result",
        refName: "op/test",
      });
      yield* home.perform(operation);
      return operation;
    });
  const undo = (operation: Effect.Success<ReturnType<typeof add>>) =>
    home
      .prepareUndo({ operation, message: "Take the result back", refName: "op/undo" })
      .pipe(Effect.flatMap(home.perform));
  return { fs, path, project, copy, git, put, get, home, state, start, add, undo };
});

type Provided = Layer.Success<typeof testLayer> | Scope.Scope;
const live = <A, E>(name: string, body: Effect.Effect<A, E, never>) => it.effect(name, () => body);
/** Saves a file between the last look at the folder and the first write. */
const savesMeanwhile = (save: Effect.Effect<void>) =>
  Effect.gen(function* () {
    const driver = yield* GitVcsDriver;
    let isSaved = false;
    return yield* makeHomeGit.pipe(
      Effect.provideService(GitVcsDriver, {
        ...driver,
        execute: (input) => {
          if (isSaved || input.args[0] !== "cat-file") return driver.execute(input);
          isSaved = true;
          return Effect.andThen(save, driver.execute(input));
        },
      }),
    );
  });
const scoped = <A, E>(effect: Effect.Effect<A, E, Provided>) =>
  effect.pipe(Effect.scoped, Effect.provide(testLayer));

describe("bringing a result home", () => {
  live(
    "adds files of every kind to a clean folder and takes them back exactly",
    scoped(
      Effect.gen(function* () {
        const t = yield* setup();
        const before = yield* t.state;
        const base = yield* t.start;
        yield* t.put(t.copy, "a.txt", changed(NUMBERS, [3, "agent"]));
        yield* t.put(t.copy, 'new dir/näw "q".txt', "new\n");
        yield* t.put(t.copy, "pic.bin", new Uint8Array([9, 0, 255, 10, 13]));
        yield* t.put(t.copy, "win.txt", "one\r\nzwei\r\n");
        yield* t.fs.chmod(t.path.join(t.copy, "run.sh"), 0o755);
        yield* t.fs.remove(t.path.join(t.copy, "deep/er/c.txt"));
        yield* t.fs.rename(t.path.join(t.copy, "b.txt"), t.path.join(t.copy, "moved.txt"));
        yield* t.fs.remove(t.path.join(t.copy, "link"));
        yield* Effect.promise(() => NodeFSP.symlink("run.sh", t.path.join(t.copy, "link")));
        yield* t.put(t.copy, "ignored/secret", "stays in the copy");
        expect(yield* t.state).toEqual(before);

        const operation = yield* t.add(base);
        const after = yield* t.state;
        expect(yield* t.get(t.project, "a.txt")).toBe(changed(NUMBERS, [3, "agent"]));
        expect(yield* t.get(t.project, 'new dir/näw "q".txt')).toBe("new\n");
        expect(yield* t.get(t.project, "win.txt")).toBe("one\r\nzwei\r\n");
        expect(after.files["link"]).toBe("link run.sh");
        expect(after.files["run.sh"]).toMatch(/^755 /);
        expect(after.files["b.txt"]).toBeUndefined();
        expect(after.files["ignored/secret"]).toBeUndefined();
        expect(yield* t.fs.exists(t.path.join(t.project, "deep"))).toBe(false);
        expect(after.index).toEqual(before.index);
        expect(after.refs).toEqual(before.refs);

        yield* t.undo(operation);
        expect(yield* t.state).toEqual(before);
      }),
    ),
  );

  live(
    "a save in the last moment stays, and the files written before it go back",
    scoped(
      Effect.gen(function* () {
        const t = yield* setup();
        const base = yield* t.start;
        yield* t.put(t.copy, "a.txt", changed(NUMBERS, [3, "from the copy"]));
        yield* t.put(t.copy, "b.txt", changed(NUMBERS, [3, "from the copy"]));
        const operation = yield* t.home.prepareAdd({
          cwd: t.project,
          base,
          result: yield* t.home.treeOf(t.copy),
          kind: "changes",
          message: "Add the result",
          refName: "op/test",
        });
        const own = changed(NUMBERS, [30, "just saved"]);
        const racing = yield* savesMeanwhile(t.put(t.project, "b.txt", own).pipe(Effect.orDie));
        const error = yield* Effect.flip(racing.perform(operation));
        expect(error).toMatchObject({ clashes: [{ path: "b.txt", reason: "running" }] });
        expect(yield* t.get(t.project, "b.txt")).toBe(own);
        expect(yield* t.get(t.project, "a.txt")).toBe(NUMBERS);
      }),
    ),
  );

  it.effect.each(["a folder", "a file"] as const)(
    "replaces %s by the other kind, and back",
    (was) =>
      scoped(
        Effect.gen(function* () {
          const t = yield* setup();
          if (was === "a folder") yield* t.put(t.project, "x/b.txt", "old\n");
          else yield* t.put(t.project, "x", "old\n");
          const before = yield* t.state;
          const base = yield* t.start;
          yield* t.fs.remove(t.path.join(t.copy, "x"), { recursive: true });
          yield* was === "a folder"
            ? t.put(t.copy, "x", "new\n")
            : t.put(t.copy, "x/b.txt", "new\n");
          const operation = yield* t.add(base);
          expect(yield* t.get(t.project, was === "a folder" ? "x" : "x/b.txt")).toBe("new\n");
          yield* t.undo(operation);
          expect((yield* t.state).files).toEqual(before.files);
          yield* t.home.perform(operation);
          // The stop came after the files were written and before the branch moved.
          yield* t.home.recover({
            ...operation,
            head: { branch: "main", old: null, new: "0".repeat(40) },
          });
          expect((yield* t.state).files).toEqual(before.files);
        }),
      ),
  );

  live(
    "leaves uncommitted, partly staged, untracked and ignored files and the stash alone",
    scoped(
      Effect.gen(function* () {
        const t = yield* setup();
        yield* t.put(t.project, "b.txt", "stashed\n");
        yield* t.git(t.project, "stash");
        yield* t.put(t.project, "a.txt", changed(NUMBERS, [2, "staged"]));
        yield* t.git(t.project, "add", "a.txt");
        yield* t.put(t.project, "a.txt", changed(NUMBERS, [2, "staged"], [38, "unstaged"]));
        yield* t.put(t.project, "mine.txt", "untracked\n");
        yield* t.put(t.project, "ignored/cache", "cache\n");
        yield* t.fs.remove(t.path.join(t.project, "win.txt"));
        yield* t.fs.chmod(t.path.join(t.project, "a.txt"), 0o600);
        const before = yield* t.state;
        const base = yield* t.start;
        expect(yield* t.state).toEqual(before);
        expect(yield* t.get(t.copy, "a.txt")).toBe(
          changed(NUMBERS, [2, "staged"], [38, "unstaged"]),
        );
        expect(yield* t.get(t.copy, "mine.txt")).toBe("untracked\n");
        expect(yield* t.fs.exists(t.path.join(t.copy, "win.txt"))).toBe(false);
        expect(yield* t.git(t.copy, "diff", "--cached", "--name-only")).toBe("");

        yield* t.put(
          t.copy,
          "a.txt",
          changed(NUMBERS, [2, "staged"], [20, "agent"], [38, "unstaged"]),
        );
        yield* t.put(t.copy, "added.txt", "agent\n");
        const operation = yield* t.add(base);
        const after = yield* t.state;
        expect(yield* t.get(t.project, "a.txt")).toBe(
          changed(NUMBERS, [2, "staged"], [20, "agent"], [38, "unstaged"]),
        );
        expect(after.files["a.txt"]).toMatch(/^600 /);
        expect(after.index).toEqual(before.index);
        expect(after.stash).toEqual(before.stash);
        yield* t.undo(operation);
        expect(yield* t.state).toEqual(before);

        const committed = yield* t.add(base, "commit");
        expect(yield* t.git(t.project, "show", "HEAD:a.txt")).toBe(changed(NUMBERS, [20, "agent"]));
        expect(yield* t.git(t.project, "show", ":a.txt")).toBe(
          changed(NUMBERS, [2, "staged"], [20, "agent"]),
        );
        expect(yield* t.git(t.project, "diff", "--cached", "--name-only")).toBe("a.txt\n");
        expect(yield* t.git(t.project, "log", "--format=%an %s", "-2")).toBe(
          "Test Add the result\nTest Initial\n",
        );
        expect(yield* t.get(t.project, "mine.txt")).toBe("untracked\n");
        yield* t.undo(committed);
        expect(yield* t.state).toEqual(before);
      }),
    ),
  );

  live(
    "names the lines both changed and writes nothing",
    scoped(
      Effect.gen(function* () {
        const t = yield* setup();
        const base = yield* t.start;
        yield* t.put(t.copy, "a.txt", changed(NUMBERS, [3, "agent"]));
        yield* t.put(t.copy, "b.txt", changed(NUMBERS, [3, "agent"]));
        yield* t.put(t.project, "a.txt", changed(NUMBERS, [3, "person"]));
        const before = yield* t.state;
        const refused = yield* Effect.flip(t.add(base));
        expect(refused).toMatchObject({
          code: "clash",
          clashes: [{ path: "a.txt", reason: "lines" }],
        });
        expect(yield* t.state).toEqual(before);

        const project = yield* t.home.present(t.project, "fit/test");
        const { operation, paths } = yield* t.home.prepareFit({
          copy: t.copy,
          base,
          project: project.tree,
          refName: "op/fit",
        });
        yield* t.home.perform(operation);
        expect(paths).toEqual(["a.txt"]);
        expect(yield* t.home.markedFiles(t.copy, paths)).toEqual(["a.txt"]);
        yield* t.put(t.copy, "a.txt", changed(NUMBERS, [3, "both"]));
        expect(yield* t.home.markedFiles(t.copy, paths)).toEqual([]);
        const added = yield* t.add(project.tree);
        expect(yield* t.get(t.project, "a.txt")).toBe(changed(NUMBERS, [3, "both"]));
        expect(yield* t.get(t.project, "b.txt")).toBe(changed(NUMBERS, [3, "agent"]));
        yield* t.undo(added);
        expect(yield* t.state).toEqual(before);
      }),
    ),
  );

  live(
    "refuses to write over an ignored file or through a link",
    scoped(
      Effect.gen(function* () {
        const t = yield* setup();
        yield* t.put(t.project, "ignored/key", "mine\n");
        const outside = t.path.join(t.path.dirname(t.project), "outside");
        yield* t.fs.makeDirectory(outside);
        yield* t.put(t.project, ".gitignore", "ignored/\n*.log\n/out\n");
        yield* t.git(t.project, "commit", "-am", "Ignore out");
        yield* Effect.promise(() => NodeFSP.symlink(outside, t.path.join(t.project, "out")));
        const before = yield* t.state;
        const base = yield* t.start;
        yield* t.put(t.copy, ".gitignore", "");
        yield* t.put(t.copy, "ignored/key", "agent\n");
        yield* t.put(t.copy, "out/file", "agent\n");
        const refused = yield* Effect.flip(t.add(base));
        expect(refused.clashes).toEqual([
          { path: "ignored/key", reason: "present" },
          { path: "out/file", reason: "present" },
        ]);
        expect(yield* t.state).toEqual(before);
      }),
    ),
  );

  live(
    "undoes beside later edits and refuses where they touch",
    scoped(
      Effect.gen(function* () {
        const t = yield* setup();
        const base = yield* t.start;
        yield* t.put(t.copy, "a.txt", changed(NUMBERS, [3, "agent"]));
        yield* t.put(t.copy, "b.txt", changed(NUMBERS, [3, "agent"]));
        const operation = yield* t.add(base);
        yield* t.put(t.project, "a.txt", changed(NUMBERS, [3, "agent, then me"]));
        const touched = yield* t.state;
        expect((yield* Effect.flip(t.undo(operation))).clashes).toEqual([
          { path: "a.txt", reason: "lines" },
        ]);
        expect(yield* t.state).toEqual(touched);
        yield* t.put(t.project, "a.txt", changed(NUMBERS, [3, "agent"], [30, "me"]));
        yield* t.undo(operation);
        expect(yield* t.get(t.project, "a.txt")).toBe(changed(NUMBERS, [30, "me"]));
        expect(yield* t.get(t.project, "b.txt")).toBe(NUMBERS);
      }),
    ),
  );

  live(
    "keeps a published commit and takes it back with a second one",
    scoped(
      Effect.gen(function* () {
        const t = yield* setup();
        const base = yield* t.start;
        yield* t.put(t.copy, "a.txt", changed(NUMBERS, [3, "agent"]));
        const operation = yield* t.add(base, "commit");
        yield* t.git(t.project, "update-ref", "refs/remotes/origin/main", "HEAD");
        yield* t.undo(operation);
        expect(yield* t.git(t.project, "log", "--format=%s", "-3")).toBe(
          "Take the result back\nAdd the result\nInitial\n",
        );
        expect(yield* t.get(t.project, "a.txt")).toBe(NUMBERS);
        expect(yield* t.git(t.project, "status", "--porcelain")).toBe("");

        yield* t.git(t.project, "switch", "-c", "other", "HEAD~2");
        expect((yield* Effect.flip(t.undo(operation))).code).toBe("other-branch");
      }),
    ),
  );

  live(
    "works on a detached HEAD, in a repository without commits, and beside a merge",
    scoped(
      Effect.gen(function* () {
        const detached = yield* setup();
        yield* detached.git(detached.project, "checkout", "--detach");
        const before = yield* detached.state;
        const base = yield* detached.start;
        yield* detached.put(detached.copy, "a.txt", changed(NUMBERS, [3, "agent"]));
        yield* detached.undo(yield* detached.add(base, "commit"));
        expect(yield* detached.state).toEqual(before);

        const unborn = yield* setup({ unborn: true });
        const empty = yield* unborn.state;
        const start = yield* unborn.start;
        yield* unborn.put(unborn.copy, "new.txt", "agent\n");
        yield* unborn.undo(yield* unborn.add(start));
        expect(yield* unborn.state).toEqual(empty);
        yield* unborn.undo(yield* unborn.add(start, "commit"));
        expect(yield* unborn.state).toEqual(empty);

        const merging = yield* setup();
        yield* merging.git(merging.project, "switch", "-c", "side");
        yield* merging.put(merging.project, "a.txt", changed(NUMBERS, [3, "side"]));
        yield* merging.git(merging.project, "commit", "-am", "Side");
        yield* merging.git(merging.project, "switch", "main");
        yield* merging.put(merging.project, "a.txt", changed(NUMBERS, [3, "main"]));
        yield* merging.git(merging.project, "commit", "-am", "Main");
        yield* Effect.ignore(merging.git(merging.project, "merge", "side"));
        const middle = yield* merging.state;
        expect(middle.status).toContain("u UU");
        const mixed = yield* merging.start;
        yield* merging.put(merging.copy, "b.txt", changed(NUMBERS, [3, "agent"]));
        expect((yield* Effect.flip(merging.add(mixed, "commit"))).code).toBe("commit-blocked");
        const operation = yield* merging.add(mixed);
        expect((yield* merging.state).index).toEqual(middle.index);
        yield* merging.undo(operation);
        expect(yield* merging.state).toEqual(middle);
      }),
    ),
  );

  live(
    "says that a submodule cannot come along and leaves it alone",
    scoped(
      Effect.gen(function* () {
        const t = yield* setup();
        const module = t.path.join(t.path.dirname(t.project), "module");
        yield* t.fs.makeDirectory(module);
        yield* t.git(module, "init", "-b", "main");
        yield* t.put(module, "m.txt", "m\n");
        yield* t.git(module, "add", ".");
        const identity = ["-c", "user.name=Test", "-c", "user.email=test@example.com"];
        yield* t.git(module, ...identity, "commit", "-m", "Module");
        const allow = ["-c", "protocol.file.allow=always"];
        yield* t.git(t.project, ...allow, "submodule", "add", module, "sub");
        yield* t.git(t.project, "commit", "-m", "Submodule");
        const before = yield* t.state;
        const base = yield* t.start;
        yield* t.git(t.copy, ...allow, "submodule", "update", "--init");
        yield* t.put(t.copy, "a.txt", changed(NUMBERS, [3, "agent"]));
        yield* t.undo(yield* t.add(base));
        expect(yield* t.state).toEqual(before);
        const inner = t.path.join(t.copy, "sub");
        yield* t.put(inner, "m.txt", "agent\n");
        expect(yield* t.home.withWork(t.copy)).toEqual(["sub"]);
        yield* t.git(inner, ...identity, "commit", "-am", "Inside");
        expect((yield* Effect.flip(t.add(base))).clashes).toEqual([
          { path: "sub", reason: "repository" },
        ]);
        expect(yield* t.state).toEqual(before);
      }),
    ),
  );

  live(
    "puts back the exact bytes of a file whose line ends Git would change",
    scoped(
      Effect.gen(function* () {
        const t = yield* setup();
        yield* t.put(t.project, ".gitattributes", "*.txt text eol=lf\n");
        yield* t.put(t.project, "a.txt", NUMBERS.replace("line 5\n", "line 5\r\n"));
        const before = yield* t.state;
        const base = yield* t.start;
        yield* t.put(t.copy, "a.txt", changed(NUMBERS, [30, "agent"]));
        yield* t.undo(yield* t.add(base));
        expect(yield* t.state).toEqual(before);
      }),
    ),
  );

  live(
    "finishes or takes back an addition that a stop cut in the middle",
    scoped(
      Effect.gen(function* () {
        const t = yield* setup();
        yield* t.put(t.project, "mine.txt", "mine\n");
        const before = yield* t.state;
        const base = yield* t.start;
        yield* t.put(t.copy, "a.txt", changed(NUMBERS, [3, "agent"]));
        yield* t.put(t.copy, "b.txt", changed(NUMBERS, [3, "agent"]));
        yield* t.put(t.copy, "x/new.txt", "agent\n");
        const operation = yield* t.home.prepareAdd({
          cwd: t.project,
          base,
          result: yield* t.home.treeOf(t.copy),
          kind: "commit",
          message: "Add",
          refName: "op/cut",
        });
        yield* t.put(t.project, "a.txt", changed(NUMBERS, [3, "agent"]));
        yield* t.put(t.project, "x/new.txt", "agent\n");
        expect(yield* t.home.recover(operation)).toEqual({ finished: false, left: [] });
        expect(yield* t.state).toEqual(before);
        yield* t.home.perform(operation);
        expect(yield* t.home.recover(operation)).toEqual({ finished: true, left: [] });
        expect(yield* t.git(t.project, "log", "--format=%s", "-1")).toBe("Add\n");
      }),
    ),
  );

  live(
    "says so for a folder without Git",
    scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const home = yield* makeHomeGit;
        const folder = yield* fs.makeTempDirectoryScoped();
        expect((yield* Effect.flip(home.present(folder, "start/none"))).code).toBe("no-repository");
      }),
    ),
  );
});
