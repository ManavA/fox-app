/**
 * A folder an agent works in can hold a repository the agent made, and once that repository is a
 * gitlink in the index, Git looks inside it with its settings: its `core.fsmonitor`, clean filters
 * and remotes are programs. Fox runs Git outside the agent's sandbox, so it must never look inside.
 */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { type FolderStamp, isSameFolder } from "./agentFiles.ts";

/**
 * The repository Git works on, whatever the folder's `.git` file says. For a folder whose agent
 * could change that file after it was checked.
 */
export const BoundRepository = Context.Reference<
  | {
      readonly gitDir: string;
      readonly commonDir: string;
      readonly workTree: string;
      /** The folders that lead to `workTree`, as they were when it was checked. */
      readonly folders?: ReadonlyArray<FolderStamp>;
    }
  | undefined
>("t3/vcs/BoundRepository", { defaultValue: () => undefined });

/** Git finds the work tree by its path, so files read since the check can come from elsewhere. */
export const boundFoldersStayed = Effect.gen(function* () {
  const bound = yield* BoundRepository;
  const stayed = yield* Effect.forEach(bound?.folders ?? [], isSameFolder);
  return !stayed.includes(false);
});

export const boundRepositoryEnv = (bound: (typeof BoundRepository)["Service"]): NodeJS.ProcessEnv =>
  bound === undefined
    ? {}
    : { GIT_DIR: bound.gitDir, GIT_COMMON_DIR: bound.commonDir, GIT_WORK_TREE: bound.workTree };

const GLOBAL_OPTIONS_WITH_VALUE = new Set([
  "-c",
  "-C",
  "--config-env",
  "--git-dir",
  "--namespace",
  "--work-tree",
]);
const COMPARES_FILES = new Set(["diff", "diff-files", "diff-index", "status"]);
const WRITES_FILES = new Set([
  "am",
  "checkout",
  "cherry-pick",
  "merge",
  "pull",
  "read-tree",
  "rebase",
  "reset",
  "restore",
  "revert",
  "stash",
  "switch",
]);

const subcommandIndex = (args: ReadonlyArray<string>) => {
  let index = 0;
  while (args[index]?.startsWith("-")) {
    index += GLOBAL_OPTIONS_WITH_VALUE.has(args[index]!) ? 2 : 1;
  }
  return index;
};

/**
 * Git's arguments, changed so that it stays out of nested repositories. Only options do this:
 * `.gitmodules`, which the agent writes, outranks the matching settings.
 */
export const outsideNestedRepositories = (args: ReadonlyArray<string>): ReadonlyArray<string> => {
  const index = subcommandIndex(args);
  const subcommand = args[index];
  if (subcommand === undefined) return args;
  const before = args.slice(0, index + 1);
  const rest = args.slice(index + 1);
  // With `submodule.recurse` in the person's settings these write files inside submodules.
  if (WRITES_FILES.has(subcommand)) {
    const fetching = subcommand === "pull" ? ["--no-recurse-submodules"] : [];
    return ["-c", "submodule.recurse=false", ...before, ...fetching, ...rest];
  }
  if (subcommand === "fetch") return [...before, "--no-recurse-submodules", ...rest];
  if (!COMPARES_FILES.has(subcommand)) return args;
  const separator = rest.indexOf("--");
  const given = rest.findIndex(
    (arg, at) => (separator === -1 || at < separator) && arg.startsWith("--ignore-submodules"),
  );
  if (given === -1) return [...before, "--ignore-submodules=dirty", ...rest];
  // `all`, which a bare option means, looks inside even less.
  return /^--ignore-submodules(?:=all)?$/.test(rest[given]!)
    ? args
    : // Work inside is looked for apart, with `makeNestedInspection`.
      [...before, ...rest.with(given, "--ignore-submodules=dirty")];
};

type RunGit<E, R> = (
  args: ReadonlyArray<string>,
  options?: { readonly stdin?: string },
) => Effect.Effect<string, E, R>;

/** Paths of the index's gitlinks, from the repository's root. `git` must return all output. */
export const listGitlinks = <E, R>(
  git: RunGit<E, R>,
  pathspecs: ReadonlyArray<string> = [":(top)"],
) =>
  git(["ls-files", "--stage", "--full-name", "-z", "--", ...pathspecs]).pipe(
    Effect.map((stdout) => [
      ...new Set(
        Array.from(stdout.matchAll(/(?:^|\0)160000 [^\t]+\t([^\0]+)/g), (match) => match[1]!),
      ),
    ]),
  );

/** `git add` compares a gitlink by looking inside, so a broad add leaves them all out. */
export const excludeGitlinks = (gitlinks: ReadonlyArray<string>) =>
  gitlinks.map((file) => `:(top,exclude,literal)${file}`);

/** Records the commit each gitlink is at, which reads only its HEAD. */
export const recordGitlinks = Effect.fnUntraced(function* <E, R>(
  git: RunGit<E, R>,
  gitlinks: ReadonlyArray<string>,
) {
  if (gitlinks.length === 0) return;
  // An add may have replaced a folder above one with a file or a link.
  const left = new Set(yield* listGitlinks(git));
  const present = gitlinks.filter((file) => left.has(file));
  if (present.length === 0) return;
  const toRoot = (yield* git(["rev-parse", "--show-cdup"])).replace(/\n$/, "");
  yield* git(
    [
      ...(toRoot === "" ? [] : ["-C", toRoot]),
      "update-index",
      "--add",
      "--remove",
      "--replace",
      "-z",
      "--stdin",
    ],
    { stdin: `${present.join("\0")}\0` },
  );
});

/** `git add -A` for the whole repository, without looking inside nested repositories. */
export const addAll = Effect.fnUntraced(function* <E, R>(git: RunGit<E, R>) {
  const gitlinks = yield* listGitlinks(git);
  yield* git([
    "add",
    "-A",
    ...(gitlinks.length === 0 ? [] : ["--", ":(top)", ...excludeGitlinks(gitlinks)]),
  ]);
  yield* recordGitlinks(git, gitlinks);
});

/**
 * Settings for `git commit`, which prints a status when a hook leaves nothing to commit and has no
 * option to stay out of nested repositories. They must name every submodule `.gitmodules` names.
 */
export const commitSubmoduleSettings = Effect.fnUntraced(function* <E, R>(git: RunGit<E, R>) {
  const root = (yield* git(["rev-parse", "--show-toplevel"])).replace(/\n$/, "");
  const names = new Set<string>();
  for (const source of [
    ["--file", `${root}/.gitmodules`],
    ["--blob", ":.gitmodules"],
    ["--blob", "HEAD:.gitmodules"],
  ]) {
    const keys = yield* git([
      "config",
      ...source,
      "--null",
      "--name-only",
      "--get-regexp",
      "^submodule\\.",
    ]).pipe(Effect.orElseSucceed(() => ""));
    for (const key of keys.split("\0")) {
      const name = /^submodule\.([^]+)\.[^.]+$/.exec(key)?.[1];
      if (name !== undefined) names.add(name);
    }
  }
  return Array.from(names, (name) => [`submodule.${name}.ignore`, "dirty"] as const);
});

/** A submodule's folder was replaced while its files were read, so they may be another folder's. */
export class SubmoduleMoved extends Schema.TaggedError<SubmoduleMoved>()("SubmoduleMoved", {}) {}
