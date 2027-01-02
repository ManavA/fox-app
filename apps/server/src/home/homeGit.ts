// oxlint-disable effecttsgo/node-builtin-import -- Effect's FileSystem has no lstat, so a link would be followed
import * as NodeFSP from "node:fs/promises";

import {
  type HomeClash,
  type HomeCommitBlock,
  HomeFailure,
  type HomeKind,
} from "@t3tools/contracts/home";
import * as Cache from "effect/Cache";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";

import { GitVcsDriver, RepositoryHooks, type ExecuteGitInput } from "../vcs/GitVcsDriver.ts";
import { makeNestedInspection } from "../vcs/nestedInspection.ts";
import * as NestedRepositories from "../vcs/nestedRepositories.ts";

export const HOME_REFS_PREFIX = "refs/fox/home";
const LINK = "120000";
const GITLINK = "160000";
const READ_BATCH = 200;
const FOX_IDENTITY = {
  GIT_AUTHOR_NAME: "Fox",
  GIT_AUTHOR_EMAIL: "fox@localhost",
  GIT_AUTHOR_DATE: "@0 +0000",
  GIT_COMMITTER_NAME: "Fox",
  GIT_COMMITTER_EMAIL: "fox@localhost",
  GIT_COMMITTER_DATE: "@0 +0000",
};

const Stored = Schema.Struct({
  mode: Schema.String,
  /** The file's exact bytes, or a link's target, as an unfiltered blob. */
  raw: Schema.String,
  permissions: Schema.optionalKey(Schema.Int),
});
type Stored = typeof Stored.Type;
const IndexEntry = Schema.Struct({ mode: Schema.String, oid: Schema.String });
type IndexEntry = typeof IndexEntry.Type;

/** One change of a folder, kept until it is known to be complete or taken back. */
export const HomeOperation = Schema.Struct({
  root: Schema.String,
  /** The folder's files before and after, as Git sees them. */
  from: Schema.String,
  to: Schema.String,
  files: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      before: Schema.NullOr(Stored),
      after: Schema.NullOr(Stored),
    }),
  ),
  index: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      before: Schema.NullOr(IndexEntry),
      after: Schema.NullOr(IndexEntry),
    }),
  ),
  head: Schema.NullOr(
    Schema.Struct({
      branch: Schema.NullOr(Schema.String),
      old: Schema.NullOr(Schema.String),
      new: Schema.NullOr(Schema.String),
    }),
  ),
  /** Of an undo: the chat's copy still held the result, so what it holds later is what counts. */
  copyHeld: Schema.optionalKey(Schema.Boolean),
});
export type HomeOperation = typeof HomeOperation.Type;

export interface HomePreview {
  readonly root: string;
  readonly from: string;
  readonly to: string;
  readonly files: number;
  readonly clashes: ReadonlyArray<HomeClash>;
  readonly commit:
    | { readonly block: HomeCommitBlock; readonly paths: ReadonlyArray<string> }
    | {
        readonly block: null;
        readonly head: string | null;
        readonly branch: string | null;
        readonly tree: string;
        readonly index: { readonly from: string; readonly to: string };
      };
}

interface Change {
  readonly path: string;
  readonly before: IndexEntry | null;
  readonly after: IndexEntry | null;
}

const fail = (
  code: HomeFailure["code"],
  detail: string,
  clashes?: ReadonlyArray<HomeClash>,
): HomeFailure => new HomeFailure({ code, detail, ...(clashes === undefined ? {} : { clashes }) });

const clashDetail = (clashes: ReadonlyArray<HomeClash>) =>
  `The result does not fit: ${clashes
    .slice(0, 5)
    .map(({ path }) => path)
    .join(", ")}${clashes.length > 5 ? ` and ${clashes.length - 5} more` : ""}.`;

export const failClash = (clashes: ReadonlyArray<HomeClash>) =>
  fail("clash", clashDetail(clashes), clashes);

const parseChanges = (output: string): ReadonlyArray<Change> => {
  const fields = output.split("\0");
  const changes: Change[] = [];
  for (let at = 0; at + 1 < fields.length; at += 2) {
    const header = /^:(\d+) (\d+) ([0-9a-f]+) ([0-9a-f]+) /.exec(fields[at]!);
    if (header === null) continue;
    const [, oldMode, newMode, oldOid, newOid] = header;
    changes.push({
      path: fields[at + 1]!,
      before: oldMode === "000000" ? null : { mode: oldMode!, oid: oldOid! },
      after: newMode === "000000" ? null : { mode: newMode!, oid: newOid! },
    });
  }
  return changes;
};

const sameStored = (left: Stored | null, right: Stored | null) =>
  left === null || right === null
    ? left === right
    : left.mode === right.mode && left.raw === right.raw;

export const makeHomeGit = Effect.gen(function* () {
  const git = yield* GitVcsDriver;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const execute = (cwd: string, args: ReadonlyArray<string>, options?: Partial<ExecuteGitInput>) =>
    git
      .execute({
        operation: "home.git",
        cwd,
        args,
        maxOutputBytes: Infinity,
        timeoutMs: 120_000,
        ...options,
      })
      .pipe(Effect.mapError((error) => fail("git", error.detail)));
  const run = (cwd: string, args: ReadonlyArray<string>, options?: Partial<ExecuteGitInput>) =>
    execute(cwd, args, options).pipe(Effect.map(({ stdout }) => stdout));
  const line = (cwd: string, args: ReadonlyArray<string>, options?: Partial<ExecuteGitInput>) =>
    run(cwd, args, options).pipe(Effect.map((stdout) => stdout.replace(/\r?\n$/, "")));
  const optional = (cwd: string, args: ReadonlyArray<string>) =>
    execute(cwd, args, { allowNonZeroExit: true }).pipe(
      Effect.map(({ exitCode, stdout }) =>
        exitCode === 0 && stdout !== "" ? stdout.replace(/\r?\n$/, "") : null,
      ),
    );
  const node = <A>(what: () => Promise<A>) =>
    Effect.tryPromise({
      try: what,
      catch: (cause) => fail("git", cause instanceof Error ? cause.message : String(cause)),
    });
  const { withWork } = makeNestedInspection({
    git: (cwd, args, env) => run(cwd, args, env === undefined ? {} : { env }),
    fileSystem: fs,
    path,
  });

  const places = yield* Cache.makeWith(
    (cwd: string) =>
      optional(cwd, [
        "rev-parse",
        "--path-format=absolute",
        "--show-toplevel",
        "--git-dir",
        "--git-common-dir",
      ]).pipe(
        Effect.flatMap((found) => {
          const [root, gitDir, commonDir] = found?.split(/\r?\n/) ?? [];
          return root && gitDir && commonDir
            ? Effect.succeed({ root, gitDir, commonDir })
            : fail("no-repository", "This folder is not a Git repository.");
        }),
      ),
    // One action asks dozens of times, and each answer starts a process.
    { capacity: 256, timeToLive: (exit) => (Exit.isSuccess(exit) ? "5 seconds" : 0) },
  );
  const placeOf = (cwd: string) => Cache.get(places, cwd);
  const rootOf = (cwd: string) => placeOf(cwd).pipe(Effect.map(({ root }) => root));
  const headOf = (cwd: string) => optional(cwd, ["rev-parse", "--verify", "-q", "HEAD^{commit}"]);
  const branchOf = (cwd: string) => optional(cwd, ["symbolic-ref", "-q", "HEAD"]);
  const gitPath = (root: string, name: string) =>
    placeOf(root).pipe(Effect.map(({ gitDir }) => path.join(gitDir, name)));
  const emptyTree = (root: string) =>
    line(root, ["hash-object", "-t", "tree", "-w", "--stdin"], { stdin: "" });
  const treeOfCommit = (root: string, commit: string | null) =>
    commit === null ? emptyTree(root) : line(root, ["rev-parse", "--verify", `${commit}^{tree}`]);

  const scratch = Effect.fn("homeGit.scratch")(
    function* (root: string) {
      const parent = yield* gitPath(root, "fox-home");
      yield* fs.makeDirectory(parent, { recursive: true });
      return yield* fs.makeTempDirectoryScoped({ directory: parent, prefix: "work-" });
    },
    Effect.mapError((error) => (error._tag === "HomeFailure" ? error : fail("git", error.message))),
  );

  /** The folder's index in a copy, so that Git reads only files whose stat changed. */
  const copyIndex = Effect.fn("homeGit.copyIndex")(function* (root: string, folder: string) {
    const from = yield* gitPath(root, "index");
    const to = path.join(folder, "index");
    yield* node(async () => {
      const stat = await NodeFSP.stat(from).catch(() => null);
      if (stat === null) return;
      await NodeFSP.copyFile(from, to);
      // A newer index would make Git trust files written in the same tick as the real one.
      const second = Math.floor(stat.mtimeMs / 1000);
      await NodeFSP.utimes(to, second, second);
    });
    return { GIT_INDEX_FILE: to };
  });

  const treeOf = Effect.fn("homeGit.treeOf")(function* (cwd: string) {
    const root = yield* rootOf(cwd);
    const env = yield* copyIndex(root, yield* scratch(root));
    yield* NestedRepositories.addAll((args, options) => run(root, args, { ...options, env }));
    return yield* line(root, ["write-tree"], { env });
  }, Effect.scoped);

  const commitTree = (root: string, tree: string, parents: ReadonlyArray<string>) =>
    line(
      root,
      [
        "-c",
        "commit.gpgSign=false",
        "commit-tree",
        tree,
        ...parents.flatMap((parent) => ["-p", parent]),
        "-m",
        "Files kept by Fox",
      ],
      { env: FOX_IDENTITY },
    );
  const keepRef = (root: string, name: string, commit: string) =>
    run(root, ["update-ref", `${HOME_REFS_PREFIX}/${name}`, commit]);
  const dropRef = (root: string, name: string) =>
    run(root, ["update-ref", "-d", `${HOME_REFS_PREFIX}/${name}`]).pipe(Effect.ignore);

  /** The folder's present files as a commit in Fox's own ref space. Nothing in the folder moves. */
  const present = Effect.fn("homeGit.present")(function* (cwd: string, name: string) {
    const root = yield* rootOf(cwd);
    const head = yield* headOf(root);
    const tree = yield* treeOf(root);
    const commit = yield* commitTree(root, tree, head === null ? [] : [head]);
    yield* keepRef(root, name, commit);
    return { root, head, tree, commit };
  });

  const changesBetween = (root: string, from: string, to: string) =>
    from === to
      ? Effect.succeed<ReadonlyArray<Change>>([])
      : run(root, [
          "diff-tree",
          "-r",
          "-z",
          "--raw",
          "--no-renames",
          "--full-index",
          from,
          to,
        ]).pipe(Effect.map(parseChanges));

  const measure = Effect.fn("homeGit.measure")(function* (root: string, from: string, to: string) {
    if (from === to) return { files: 0, lines: 0 };
    const output = yield* run(root, [
      "diff-tree",
      "-r",
      "-z",
      "--numstat",
      "--no-renames",
      "--no-ext-diff",
      from,
      to,
    ]);
    const records = output.split("\0").filter(Boolean);
    return {
      files: records.length,
      lines: records.reduce((sum, record) => {
        const [added, removed] = record.split("\t", 2);
        return sum + (Number(added) || 0) + (Number(removed) || 0);
      }, 0),
    };
  });

  /** Three trees in, one out, with nothing in any folder touched. */
  const merge = Effect.fn("homeGit.merge")(function* (
    root: string,
    base: string,
    ours: string,
    theirs: string,
  ) {
    if (base === theirs || ours === theirs) return { tree: ours, paths: [] as string[] };
    if (base === ours) return { tree: theirs, paths: [] as string[] };
    // `--merge-base` needs Git 2.40, and macOS brings 2.39. A shared parent says the same.
    const parent = yield* commitTree(root, base, []);
    const [left, right] = [
      yield* commitTree(root, ours, [parent]),
      yield* commitTree(root, theirs, [parent]),
    ];
    const merged = yield* execute(
      root,
      [
        "-c",
        "merge.directoryRenames=false",
        "merge-tree",
        "--write-tree",
        "-z",
        "--name-only",
        "--no-messages",
        left,
        right,
      ],
      { allowNonZeroExit: true },
    );
    const [tree, ...paths] = merged.stdout.split("\0").filter(Boolean);
    if (Number(merged.exitCode) > 1 || tree === undefined)
      return yield* fail("git", merged.stderr.trim() || "Git could not compare the two folders.");
    return { tree, paths: [...new Set(paths)] };
  });

  const lstat = (file: string) =>
    node(() =>
      NodeFSP.lstat(file).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
        throw error;
      }),
    );

  const stampOf = (root: string, file: string) =>
    Effect.map(lstat(path.join(root, file)), (stat) =>
      // A folder is no file, as in `readStored`: Fox's own removals can take it away.
      stat === null || stat.isDirectory()
        ? null
        : `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.mode}`,
    );

  const inTheWay = Effect.fn("homeGit.inTheWay")(function* (
    root: string,
    changes: ReadonlyArray<Change>,
  ) {
    const removed = new Set(
      changes.flatMap((change) => (change.before === null ? [] : change.path)),
    );
    const checkedFolders = new Map<string, boolean>();
    const clashes: HomeClash[] = [];
    for (const change of changes) {
      if (change.before?.mode === GITLINK || change.after?.mode === GITLINK) {
        clashes.push({ path: change.path, reason: "repository" });
        continue;
      }
      if (change.after === null) continue;
      const parts = change.path.split("/");
      let blocked = false;
      for (let depth = 1; depth < parts.length && !blocked; depth++) {
        const folder = parts.slice(0, depth).join("/");
        if (removed.has(folder)) break;
        let bad = checkedFolders.get(folder);
        if (bad === undefined) {
          const stat = yield* lstat(path.join(root, folder));
          bad = stat !== null && !stat.isDirectory();
          checkedFolders.set(folder, bad);
        }
        blocked = bad;
      }
      if (!blocked && change.before === null) {
        const stat = yield* lstat(path.join(root, change.path));
        blocked =
          stat !== null &&
          !(stat.isDirectory() && [...removed].some((file) => file.startsWith(`${change.path}/`)));
      }
      if (blocked) clashes.push({ path: change.path, reason: "present" });
    }
    return clashes;
  });

  const UNFINISHED = [
    "MERGE_HEAD",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "rebase-merge",
    "rebase-apply",
  ];
  const isUnfinished = Effect.fn("homeGit.isUnfinished")(function* (root: string) {
    for (const name of UNFINISHED) {
      if ((yield* lstat(yield* gitPath(root, name))) !== null) return true;
    }
    return (yield* run(root, ["ls-files", "--unmerged", "-z"])) !== "";
  });

  const previewCommit = Effect.fn("homeGit.previewCommit")(function* (
    root: string,
    base: string,
    result: string,
  ): Effect.fn.Return<HomePreview["commit"], HomeFailure> {
    const [unfinished, identity, head] = yield* Effect.all(
      [isUnfinished(root), optional(root, ["var", "GIT_COMMITTER_IDENT"]), headOf(root)],
      { concurrency: 3 },
    );
    if (unfinished) return { block: "unfinished", paths: [] };
    if (identity === null) return { block: "no-identity", paths: [] };
    const headTree = yield* treeOfCommit(root, head);
    const committed = yield* merge(root, base, headTree, result);
    const staged = yield* line(root, ["write-tree"]);
    const index = staged === headTree ? committed : yield* merge(root, base, staged, result);
    const paths = [...new Set([...committed.paths, ...index.paths])];
    if (paths.length > 0 || committed.tree === headTree)
      return { block: "builds-on-changes", paths };
    return {
      block: null,
      head,
      branch: yield* branchOf(root),
      tree: committed.tree,
      index: { from: staged, to: index.tree },
    };
  });

  const previewFiles = Effect.fn("homeGit.previewFiles")(function* (input: {
    readonly cwd: string;
    readonly base: string;
    readonly result: string;
  }) {
    const root = yield* rootOf(input.cwd);
    const from = yield* treeOf(root);
    const { tree: to, paths } = yield* merge(root, input.base, from, input.result);
    const changes = yield* changesBetween(root, from, to);
    const clashes: ReadonlyArray<HomeClash> =
      paths.length > 0
        ? paths.map((file) => ({ path: file, reason: "lines" as const }))
        : yield* inTheWay(root, changes);
    return { root, from, to, files: changes.length, clashes };
  });

  /** Whether `base`..`result` fits into the folder as it is now. Writes nothing in the folder. */
  const preview = Effect.fn("homeGit.preview")(function* (input: {
    readonly cwd: string;
    readonly base: string;
    readonly result: string;
  }) {
    const root = yield* rootOf(input.cwd);
    const [files, commit] = yield* Effect.all(
      [previewFiles(input), previewCommit(root, input.base, input.result)],
      { concurrency: 2 },
    );
    return { ...files, commit } satisfies HomePreview;
  });

  const hashFiles = Effect.fn("homeGit.hashFiles")(function* (
    root: string,
    folder: string,
    files: ReadonlyArray<string>,
    filtered: boolean,
  ) {
    const plain = files.filter((file) => !/[\n"\\]/.test(file));
    const hashed = new Map<string, string>();
    if (plain.length > 0) {
      const oids = (yield* run(
        root,
        ["hash-object", "-w", ...(filtered ? [] : ["--no-filters"]), "--stdin-paths"],
        {
          stdin: `${plain.map((file) => (filtered ? file : path.join(folder, file))).join("\n")}\n`,
        },
      ))
        .trimEnd()
        .split("\n");
      plain.forEach((file, at) => hashed.set(file, oids[at]!));
    }
    for (const file of files) {
      if (hashed.has(file)) continue;
      hashed.set(
        file,
        yield* line(root, [
          "hash-object",
          "-w",
          ...(filtered ? [] : ["--no-filters"]),
          "--",
          filtered ? file : path.join(folder, file),
        ]),
      );
    }
    return hashed;
  });

  /** What is at each path, byte for byte. */
  const readStored = Effect.fn("homeGit.readStored")(function* (
    root: string,
    folder: string,
    files: ReadonlyArray<string>,
  ) {
    const stored = new Map<string, Stored | null>();
    const regular: string[] = [];
    const stats = new Map<string, { readonly mode: string; readonly permissions: number }>();
    for (const file of files) {
      const full = path.join(folder, file);
      const stat = yield* lstat(full);
      if (stat === null || stat.isDirectory()) {
        stored.set(file, null);
      } else if (stat.isSymbolicLink()) {
        const target = yield* node(() => NodeFSP.readlink(full, { encoding: "buffer" }));
        const raw = yield* line(root, ["hash-object", "-w", "--no-filters", "--stdin"], {
          stdin: target,
        });
        stored.set(file, { mode: LINK, raw });
      } else if (stat.isFile()) {
        regular.push(file);
        stats.set(file, {
          mode: (stat.mode & 0o100) === 0 ? "100644" : "100755",
          permissions: stat.mode & 0o7777,
        });
      } else {
        return yield* failClash([{ path: file, reason: "present" }]);
      }
    }
    const hashed = yield* hashFiles(root, folder, regular, false);
    for (const file of regular) stored.set(file, { raw: hashed.get(file)!, ...stats.get(file)! });
    return stored;
  });

  const readBlobs = Effect.fn("homeGit.readBlobs")(function* (
    root: string,
    oids: ReadonlyArray<string>,
  ) {
    const found = new Map<string, Uint8Array>();
    const unique = [...new Set(oids)];
    for (let start = 0; start < unique.length; start += READ_BATCH) {
      let bytes = new Uint8Array();
      yield* run(root, ["cat-file", "--batch"], {
        stdin: `${unique.slice(start, start + READ_BATCH).join("\n")}\n`,
        decodeStdout: (output) => {
          bytes = output.slice();
          return "";
        },
      });
      for (let at = 0; at < bytes.length;) {
        const end = bytes.indexOf(10, at);
        const [oid, , size] = new TextDecoder().decode(bytes.subarray(at, end)).split(" ");
        if (size === undefined) return yield* fail("git", "A kept file is no longer there.");
        found.set(oid!, bytes.slice(end + 1, end + 1 + Number(size)));
        at = end + 1 + Number(size) + 1;
      }
    }
    return found;
  });

  /** The files of `tree` as a checkout would write them, put in a folder beside the project. */
  const stage = Effect.fn("homeGit.stage")(function* (
    root: string,
    folder: string,
    tree: string,
    files: ReadonlyArray<string>,
  ) {
    const work = path.join(folder, "files");
    yield* fs.makeDirectory(work).pipe(Effect.mapError((error) => fail("git", error.message)));
    if (files.length > 0) {
      const env = {
        GIT_INDEX_FILE: path.join(folder, "staged-index"),
        GIT_DIR: (yield* placeOf(root)).gitDir,
        GIT_WORK_TREE: work,
      };
      yield* run(work, ["read-tree", tree], { env });
      yield* run(work, ["checkout-index", "-f", "-z", "--stdin"], {
        env,
        stdin: `${files.join("\0")}\0`,
      });
    }
    return work;
  });

  const storedTree = Effect.fn("homeGit.storedTree")(function* (
    root: string,
    folder: string,
    name: string,
    entries: ReadonlyArray<readonly [string, Stored | null]>,
  ) {
    const env = { GIT_INDEX_FILE: path.join(folder, name) };
    yield* run(root, ["read-tree", "--empty"], { env });
    yield* run(root, ["update-index", "-z", "--index-info"], {
      env,
      stdin: entries
        .flatMap(([file, stored]) =>
          stored === null ? [] : [`${stored.mode} ${stored.raw}\t${file}\0`],
        )
        .join(""),
    });
    return yield* line(root, ["write-tree"], { env });
  });

  /** Everything `perform` needs, with its bytes held by a ref so that no clean-up takes them. */
  const prepare = Effect.fn("homeGit.prepare")(function* (input: {
    readonly root: string;
    readonly from: string;
    readonly to: string;
    readonly refName: string;
    readonly index?: { readonly from: string; readonly to: string };
    readonly head?: HomeOperation["head"];
    /** Exact bytes to put back where the folder still holds what Fox wrote. */
    readonly exact?: HomeOperation;
  }): Effect.fn.Return<HomeOperation, HomeFailure, Scope.Scope> {
    const { root, from, to } = input;
    const changes = yield* changesBetween(root, from, to);
    const clashes = yield* inTheWay(root, changes);
    if (clashes.length > 0) return yield* failClash(clashes);
    const folder = yield* scratch(root);
    const paths = new Set(changes.map((change) => change.path));
    const exact = new Map(input.exact?.files.map((file) => [file.path, file]));
    // A file that only a filter tells apart is equal for Git, and differs in bytes.
    const all = [...new Set([...paths, ...exact.keys()])];
    const before = yield* readStored(root, root, all);
    const seen = yield* hashFiles(
      root,
      root,
      changes.flatMap((change) =>
        change.before !== null &&
        change.before.mode !== LINK &&
        before.get(change.path)?.mode !== LINK &&
        before.get(change.path) != null
          ? [change.path]
          : [],
      ),
      true,
    );
    const moved = changes.filter((change) => {
      const now = before.get(change.path) ?? null;
      if (change.before === null) return now !== null;
      if (now === null) return true;
      return (now.mode === LINK ? now.raw : seen.get(change.path)) !== change.before.oid;
    });
    if (moved.length > 0)
      return yield* failClash(moved.map((change) => ({ path: change.path, reason: "running" })));
    const known = new Map<string, Stored | null>();
    for (const [file, was] of exact) {
      if (sameStored(before.get(file) ?? null, was.after)) known.set(file, was.before);
    }
    const written = changes.flatMap((change) =>
      change.after !== null && !known.has(change.path) ? [change.path] : [],
    );
    const work = yield* stage(root, folder, to, written);
    const staged = yield* readStored(root, work, written);
    const files = all.flatMap((file) => {
      if (!paths.has(file) && !known.has(file)) return [];
      const was = before.get(file) ?? null;
      let next = known.has(file) ? known.get(file)! : (staged.get(file) ?? null);
      if (
        !known.has(file) &&
        next !== null &&
        next.mode !== LINK &&
        was?.permissions !== undefined
      ) {
        const plain = was.permissions & ~0o111;
        next = {
          ...next,
          permissions: next.mode === "100755" ? plain | ((plain & 0o444) >> 2) : plain,
        };
      }
      return sameStored(was, next) ? [] : [{ path: file, before: was, after: next }];
    });
    const index =
      input.index === undefined
        ? []
        : yield* changesBetween(root, input.index.from, input.index.to);
    const keep = (side: "before" | "after") =>
      storedTree(
        root,
        folder,
        `${side}-index`,
        files.map((file) => [file.path, file[side]] as const),
      );
    const alone = (tree: string) => commitTree(root, tree, []);
    const [earlier, ...parents] = yield* Effect.all(
      [
        keep("before"),
        keep("after").pipe(Effect.flatMap(alone)),
        alone(from),
        alone(to),
        ...(input.index === undefined ? [] : [alone(input.index.from), alone(input.index.to)]),
      ],
      { concurrency: 4 },
    );
    const kept = yield* commitTree(root, earlier!, [
      ...parents,
      ...(input.head?.new ? [input.head.new] : []),
      ...(input.head?.old ? [input.head.old] : []),
    ]);
    yield* keepRef(root, input.refName, kept);
    return {
      root,
      from,
      to,
      files,
      index: index.map((change) => ({ ...change })),
      head: input.head ?? null,
    };
  }, Effect.scoped);

  const removeEmptyParents = (root: string, file: string) =>
    node(async () => {
      for (
        let folder = path.dirname(path.join(root, file));
        folder !== root && folder.startsWith(root);
        folder = path.dirname(folder)
      ) {
        const removed = await NodeFSP.rmdir(folder).then(
          () => true,
          () => false,
        );
        if (!removed) return;
      }
    });

  /** Moves each path from one side of the operation to the other, one rename at a time. */
  const write = Effect.fn("homeGit.write")(function* (
    operation: HomeOperation,
    side: "before" | "after",
    onlyKnown: boolean,
  ) {
    const { root } = operation;
    const other = side === "after" ? "before" : "after";
    const folder = yield* scratch(root);
    const left: HomeClash[] = [];
    const seen = new Map<string, string | null>();
    for (const file of operation.files) seen.set(file.path, yield* stampOf(root, file.path));
    const now = yield* readStored(
      root,
      root,
      operation.files.map((file) => file.path),
    );
    /** False when someone saved the file after Fox compared it. */
    const isUntouched = Effect.fnUntraced(function* (file: string) {
      if ((yield* stampOf(root, file)) === seen.get(file)) return true;
      left.push({ path: file, reason: "running" });
      if (!onlyKnown) return yield* failClash(left);
      return false;
    });
    const todo = operation.files.filter((file) => {
      const current = now.get(file.path) ?? null;
      if (sameStored(current, file[side])) return false;
      if (sameStored(current, file[other])) return true;
      left.push({ path: file.path, reason: "running" });
      return false;
    });
    if (left.length > 0 && !onlyKnown) return yield* failClash(left);
    for (const file of todo) {
      if (file[side] !== null || !(yield* isUntouched(file.path))) continue;
      yield* node(() => NodeFSP.unlink(path.join(root, file.path)));
      yield* removeEmptyParents(root, file.path);
    }
    const additions = todo.filter((file) => file[side] !== null);
    for (let start = 0; start < additions.length; start += READ_BATCH) {
      const batch = additions.slice(start, start + READ_BATCH);
      const blobs = yield* readBlobs(
        root,
        batch.map((file) => file[side]!.raw),
      );
      for (const [at, file] of batch.entries()) {
        const next = file[side]!;
        const bytes = blobs.get(next.raw);
        if (bytes === undefined) return yield* fail("git", "A kept file is no longer there.");
        const target = path.join(root, file.path);
        const temporary = path.join(folder, `${start + at}`);
        yield* node(async () => {
          await NodeFSP.mkdir(path.dirname(target), { recursive: true });
          if (next.mode === LINK) {
            await NodeFSP.symlink(Buffer.from(bytes), temporary);
          } else {
            await NodeFSP.writeFile(temporary, bytes);
            const usual = (await NodeFSP.stat(temporary)).mode & 0o666;
            await NodeFSP.chmod(
              temporary,
              next.permissions ?? (next.mode === "100755" ? usual | ((usual & 0o444) >> 2) : usual),
            );
          }
        });
        if (!(yield* isUntouched(file.path))) continue;
        yield* node(async () => {
          await NodeFSP.rename(temporary, target).catch(async (error: NodeJS.ErrnoException) => {
            if (error.code !== "EXDEV") throw error;
            const beside = `${target}.fox-${process.pid}`;
            if (next.mode === LINK) await NodeFSP.symlink(Buffer.from(bytes), beside);
            else await NodeFSP.copyFile(temporary, beside);
            await NodeFSP.rename(beside, target);
          });
        });
      }
    }
    return left;
  }, Effect.scoped);

  const indexLines = (
    oidLength: number,
    changes: HomeOperation["index"],
    side: "before" | "after",
  ) =>
    // Removals first: Git refuses a file where a folder of the same name still is.
    changes
      .toSorted((left, right) => Number(left[side] !== null) - Number(right[side] !== null))
      .map(({ path: file, [side]: entry }) =>
        entry === null
          ? `0 ${"0".repeat(oidLength)}\t${file}\0`
          : `${entry.mode} ${entry.oid}\t${file}\0`,
      )
      .join("");

  const writeIndex = Effect.fn("homeGit.writeIndex")(function* (
    operation: HomeOperation,
    side: "before" | "after",
  ) {
    if (operation.index.length === 0) return;
    yield* run(operation.root, ["update-index", "-z", "--index-info"], {
      stdin: indexLines(operation.from.length, operation.index, side),
    });
    yield* run(operation.root, ["update-index", "-q", "--refresh"], {
      allowNonZeroExit: true,
    });
  });

  const moveHead = Effect.fn("homeGit.moveHead")(function* (operation: HomeOperation) {
    const { head, root } = operation;
    if (head === null) return;
    if ((yield* branchOf(root)) !== head.branch)
      return yield* fail("other-branch", "The folder is on another branch now.");
    yield* head.new === null
      ? run(root, ["update-ref", "-d", "HEAD", head.old!])
      : run(root, ["update-ref", "-m", "fox: bring a result", "HEAD", head.new, head.old ?? ""]);
  });

  /** Files, then index, then branch: until the branch moved, the whole can be taken back. */
  const perform = (operation: HomeOperation) =>
    write(operation, "after", false).pipe(
      Effect.andThen(writeIndex(operation, "after")),
      Effect.andThen(moveHead(operation)),
      Effect.onError(() => takeBack(operation).pipe(Effect.ignore)),
      Effect.asVoid,
    );

  const takeBack = Effect.fn("homeGit.takeBack")(function* (operation: HomeOperation) {
    const left = yield* write(operation, "before", true);
    yield* writeIndex(operation, "before");
    return left;
  });

  /** After a stop in the middle: true when the operation had finished, else it is taken back. */
  const recover = Effect.fn("homeGit.recover")(function* (operation: HomeOperation) {
    if (operation.head !== null) {
      const head = yield* headOf(operation.root);
      if (
        head === operation.head.new &&
        (yield* branchOf(operation.root)) === operation.head.branch
      )
        return { finished: true, left: [] as ReadonlyArray<HomeClash> };
    } else {
      const now = yield* readStored(
        operation.root,
        operation.root,
        operation.files.map((file) => file.path),
      );
      if (operation.files.every((file) => sameStored(now.get(file.path) ?? null, file.after)))
        return { finished: true, left: [] as ReadonlyArray<HomeClash> };
    }
    return { finished: false, left: yield* takeBack(operation) };
  });

  const prepareAdd = Effect.fn("homeGit.prepareAdd")(function* (input: {
    readonly cwd: string;
    readonly base: string;
    readonly result: string;
    readonly kind: HomeKind;
    readonly message: string;
    readonly refName: string;
  }) {
    if (input.kind === "changes") {
      const files = yield* previewFiles(input);
      if (files.clashes.length > 0) return yield* failClash(files.clashes);
      if (files.files === 0) return yield* fail("nothing", "The folder already has this result.");
      return yield* prepare({ ...files, refName: input.refName });
    }
    const found = yield* preview(input);
    if (found.clashes.length > 0) return yield* failClash(found.clashes);
    const { commit, root } = found;
    if (commit.block !== null) {
      return yield* fail(
        "commit-blocked",
        commit.block === "unfinished"
          ? "Finish the merge or rebase in the project first, or add the result as changes."
          : commit.block === "no-identity"
            ? "Git has no name and email for commits here. Add the result as changes."
            : "The result builds on changes that are not committed. Add it as changes.",
        commit.paths.map((file) => ({ path: file, reason: "lines" })),
      );
    }
    const created = yield* line(
      root,
      ["commit-tree", commit.tree, ...(commit.head === null ? [] : ["-p", commit.head]), "-F", "-"],
      { stdin: input.message },
    );
    return yield* prepare({
      root,
      from: found.from,
      to: found.to,
      refName: input.refName,
      index: commit.index,
      head: { branch: commit.branch, old: commit.head, new: created },
    });
  });

  /** The way back. Where nobody touched a file since, its exact bytes return. */
  const prepareUndo = Effect.fn("homeGit.prepareUndo")(function* (input: {
    readonly operation: HomeOperation;
    readonly message: string;
    readonly refName: string;
  }) {
    const { operation } = input;
    const { root } = operation;
    const now = yield* treeOf(root);
    const back = yield* merge(root, operation.to, now, operation.from);
    if (back.paths.length > 0)
      return yield* failClash(back.paths.map((file) => ({ path: file, reason: "lines" })));
    const base = {
      root,
      from: now,
      to: back.tree,
      refName: input.refName,
      exact: operation,
    };
    const { head } = operation;
    if (head === null || head.new === null) return yield* prepare(base);
    if (yield* isUnfinished(root))
      return yield* fail("commit-blocked", "Finish the merge or rebase in the project first.");
    const current = yield* headOf(root);
    const contained =
      current !== null &&
      Number(
        (yield* execute(root, ["merge-base", "--is-ancestor", head.new, current], {
          allowNonZeroExit: true,
        })).exitCode,
      ) === 0;
    if (!contained)
      return yield* fail("other-branch", "The commit is not on the branch that is open now.");
    const [added, before] = [
      yield* treeOfCommit(root, head.new),
      yield* treeOfCommit(root, head.old),
    ];
    const staged = yield* line(root, ["write-tree"]);
    const index = yield* merge(root, added, staged, before);
    const branch = yield* branchOf(root);
    const elsewhere = (yield* run(root, [
      "for-each-ref",
      "--format=%(refname)",
      "--contains",
      head.new,
      "refs/heads",
      "refs/remotes",
      "refs/tags",
    ]))
      .split("\n")
      .filter((name) => name !== "" && name !== branch);
    if (current === head.new && branch === head.branch && elsewhere.length === 0) {
      if (index.paths.length > 0)
        return yield* failClash(index.paths.map((file) => ({ path: file, reason: "lines" })));
      return yield* prepare({
        ...base,
        index: { from: staged, to: index.tree },
        head: { branch, old: head.new, new: head.old },
      });
    }
    // Others may have the commit already, so it stays and a second one takes it back.
    const reverted = yield* merge(root, added, yield* treeOfCommit(root, current), before);
    const paths = [...new Set([...index.paths, ...reverted.paths])];
    if (paths.length > 0)
      return yield* failClash(paths.map((file) => ({ path: file, reason: "lines" })));
    const created = yield* line(root, ["commit-tree", reverted.tree, "-p", current!, "-F", "-"], {
      stdin: input.message,
    });
    return yield* prepare({
      ...base,
      index: { from: staged, to: index.tree },
      head: { branch, old: current, new: created },
    });
  });

  /**
   * Puts the project's present files into the copy. Lines that both changed get Git's marks, for
   * the agent to settle there.
   */
  const prepareFit = Effect.fn("homeGit.prepareFit")(function* (input: {
    readonly copy: string;
    readonly base: string;
    readonly project: string;
    readonly refName: string;
  }) {
    const root = yield* rootOf(input.copy);
    const from = yield* treeOf(root);
    const mixed = yield* merge(root, input.base, from, input.project);
    return {
      operation: yield* prepare({ root, from, to: mixed.tree, refName: input.refName }),
      paths: mixed.paths,
    };
  });

  const markedFiles = Effect.fn("homeGit.markedFiles")(function* (
    cwd: string,
    files: ReadonlyArray<string>,
  ) {
    const root = yield* rootOf(cwd);
    const marked: string[] = [];
    for (const file of files) {
      const full = path.join(root, file);
      const stat = yield* lstat(full);
      if (stat === null || !stat.isFile() || stat.size > 16 * 1024 * 1024) continue;
      const text = yield* node(() => NodeFSP.readFile(full, "latin1"));
      if (/^<{7} /m.test(text) && /^>{7} /m.test(text)) marked.push(file);
    }
    return marked;
  });

  /** Gives a new copy the files of a snapshot and leaves them uncommitted there. */
  const startFrom = Effect.fn("homeGit.startFrom")(function* (copy: string, snapshot: string) {
    const root = yield* rootOf(copy);
    yield* run(root, ["read-tree", "--reset", "-u", snapshot]);
    if ((yield* headOf(root)) !== null) yield* run(root, ["reset", "--mixed", "-q", "HEAD"]);
  });

  /** `onto` with the given paths as they are in `source`. */
  const withPaths = Effect.fn("homeGit.withPaths")(function* (
    root: string,
    onto: string,
    source: string,
    paths: ReadonlyArray<string>,
  ) {
    if (onto === source || paths.length === 0) return onto;
    const wanted = new Set(paths);
    const changes = (yield* changesBetween(root, onto, source)).filter((change) =>
      wanted.has(change.path),
    );
    if (changes.length === 0) return onto;
    const env = { GIT_INDEX_FILE: path.join(yield* scratch(root), "index") };
    yield* run(root, ["read-tree", onto], { env });
    yield* run(root, ["update-index", "-z", "--index-info"], {
      env,
      stdin: indexLines(onto.length, changes, "after"),
    });
    return yield* line(root, ["write-tree"], { env });
  }, Effect.scoped);

  /** Adds to `onto` what `from`..`to` did to the given paths. */
  const addPart = Effect.fn("homeGit.addPart")(function* (input: {
    readonly root: string;
    readonly onto: string;
    readonly from: string;
    readonly to: string;
    readonly paths: ReadonlyArray<string>;
  }) {
    const { root, onto, from, to, paths } = input;
    const part = yield* withPaths(root, from, to, paths);
    const merged = yield* merge(root, from, onto, part);
    return yield* withPaths(root, merged.tree, to, merged.paths);
  });

  const numstat = Effect.fn("homeGit.numstat")(function* (root: string, from: string, to: string) {
    if (from === to) return [];
    const fields = (yield* run(root, [
      "diff-tree",
      "-r",
      "-z",
      "-M",
      "--numstat",
      "--no-ext-diff",
      from,
      to,
    ])).split("\0");
    const files: Array<{
      readonly path: string;
      readonly previousPath?: string;
      readonly additions: number;
      readonly deletions: number;
    }> = [];
    for (let at = 0; at < fields.length; at++) {
      const [added, removed, name] = fields[at]!.split("\t");
      if (removed === undefined) continue;
      const counts = { additions: Number(added) || 0, deletions: Number(removed) || 0 };
      if (name) files.push({ path: fields[at]!.split("\t").slice(2).join("\t"), ...counts });
      else {
        files.push({ path: fields[at + 2]!, previousPath: fields[at + 1]!, ...counts });
        at += 2;
      }
    }
    return files;
  });

  /** The changed paths that are not back to `from` in the folder itself. */
  const differFromNow = Effect.fn("homeGit.differFromNow")(function* (
    root: string,
    from: string,
    to: string,
  ) {
    const changes = yield* changesBetween(root, from, to);
    const regular: string[] = [];
    const now = new Map<string, { readonly mode: string; readonly oid?: string }>();
    for (const { path: file } of changes) {
      const full = path.join(root, file);
      const stat = yield* lstat(full);
      if (stat?.isFile()) {
        regular.push(file);
        now.set(file, { mode: (stat.mode & 0o100) === 0 ? "100644" : "100755" });
      } else if (stat !== null && !stat.isDirectory()) now.set(file, { mode: LINK });
    }
    const hashed = yield* hashFiles(root, root, regular, true);
    return new Set(
      changes.flatMap(({ path: file, before }) => {
        const present = now.get(file);
        const back =
          before === null
            ? present === undefined
            : present !== undefined &&
              present.mode === before.mode &&
              hashed.get(file) === before.oid;
        return back ? [] : [file];
      }),
    );
  });

  const patch = Effect.fn("homeGit.patch")(function* (input: {
    readonly root: string;
    readonly from: string;
    readonly to: string;
    readonly paths: ReadonlyArray<string>;
    readonly ignoreWhitespace: boolean;
    readonly maxBytes: number;
  }) {
    // Paths go into a tree, not on the command line, which has a length limit.
    const to = yield* withPaths(input.root, input.from, input.to, input.paths);
    const found = yield* execute(
      input.root,
      [
        "diff",
        "--patch",
        "--full-index",
        "-M",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        ...(input.ignoreWhitespace ? ["--ignore-all-space"] : []),
        input.from,
        to,
        "--",
      ],
      { maxOutputBytes: input.maxBytes },
    );
    return { patch: found.stdout, truncated: found.stdoutTruncated };
  });

  const countChanged = Effect.fn("homeGit.countChanged")(function* (cwd: string) {
    const root = yield* rootOf(cwd);
    const output = yield* run(root, [
      "status",
      "--porcelain=v1",
      "-z",
      "--no-renames",
      "--untracked-files=normal",
    ]);
    return output.split("\0").filter(Boolean).length;
  });

  const hasIgnored = (root: string) =>
    run(root, [
      "ls-files",
      "--others",
      "--ignored",
      "--exclude-standard",
      "--directory",
      "-z",
    ]).pipe(Effect.map((output) => output !== ""));

  /** A commit made from trees starts none of the repository's hooks, so they are named. */
  const commitHooks = Effect.fn("homeGit.commitHooks")(function* (root: string) {
    const folder = yield* gitPath(root, "hooks").pipe(
      Effect.provideService(RepositoryHooks, { _tag: "all" }),
    );
    const found: string[] = [];
    for (const name of ["pre-commit", "prepare-commit-msg", "commit-msg", "post-commit"]) {
      const stat = yield* lstat(path.join(folder, name));
      if (stat !== null && !stat.isDirectory() && (stat.mode & 0o111) !== 0) found.push(name);
    }
    return found;
  });

  const sameRepository = Effect.fn("homeGit.sameRepository")(function* (
    left: string,
    right: string,
  ) {
    const common = (cwd: string) =>
      placeOf(cwd).pipe(Effect.flatMap(({ commonDir }) => node(() => NodeFSP.realpath(commonDir))));
    return (yield* common(left)) === (yield* common(right));
  });

  return {
    rootOf,
    headOf,
    branchOf,
    treeOf,
    treeOfCommit,
    present,
    keepTree: (root: string, tree: string, name: string) =>
      commitTree(root, tree, []).pipe(Effect.tap((commit) => keepRef(root, name, commit))),
    dropRef,
    /** Whether Git still keeps the files from before and after an addition. */
    keeps: (operation: HomeOperation, name: string) =>
      Effect.forEach(
        [
          `${HOME_REFS_PREFIX}/${name}^{commit}`,
          `${operation.from}^{tree}`,
          `${operation.to}^{tree}`,
        ],
        (object) => optional(operation.root, ["rev-parse", "--verify", "-q", object]),
      ).pipe(Effect.map((found) => found.every((object) => object !== null))),
    changesBetween,
    measure,
    preview,
    prepareAdd,
    prepareUndo,
    prepareFit,
    perform,
    takeBack,
    recover,
    withPaths,
    addPart,
    numstat,
    differFromNow,
    patch,
    countChanged,
    commitHooks,
    hasIgnored,
    markedFiles,
    startFrom,
    sameRepository,
    withWork: (cwd: string) =>
      withWork(cwd).pipe(Effect.map((found) => found.map(({ file }) => file))),
    parentOf: (cwd: string, commit: string) =>
      optional(cwd, ["rev-parse", "--verify", "-q", `${commit}^1`]),
    mergeBase: (cwd: string, left: string, right: string) =>
      optional(cwd, ["merge-base", left, right]),
  };
});
export type HomeGit = Effect.Success<typeof makeHomeGit>;
