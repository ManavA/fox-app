/**
 * Looks inside the repositories nested in a work folder. An agent can rewrite a nested `.git` file
 * at any moment, so it is read once, checked, and Git is then told which repository to use.
 */
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";

import { parseGitfileTarget } from "../project/worktreeContainer.ts";
import { BoundRepository, listGitlinks } from "./nestedRepositories.ts";

type RepositoryBinding = NonNullable<(typeof BoundRepository)["Service"]>;

export interface OwnSubmodule {
  readonly cwd: string;
  readonly repository: RepositoryBinding;
}

/** Settings of a nested repository that change which files count as changed and start nothing. */
const HARMLESS_SETTING =
  /^core\.(?:autocrlf|eol|filemode|ignorecase|precomposeunicode|sparsecheckout|sparsecheckoutcone|symlinks)$/;

/** `git` fails on a non-zero exit and returns all output. */
export const makeNestedInspection = <E>(input: {
  readonly git: (
    cwd: string,
    args: ReadonlyArray<string>,
    env?: NodeJS.ProcessEnv,
  ) => Effect.Effect<string, E>;
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
}) => {
  const { git, fileSystem, path } = input;
  const line = (cwd: string, args: ReadonlyArray<string>, env?: NodeJS.ProcessEnv) =>
    git(cwd, args, env).pipe(Effect.map((stdout) => stdout.replace(/\n$/, "")));
  const contains = (folder: string, target: string) => {
    const relative = path.relative(folder, target);
    return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
  };

  const gitDirOf = (cwd: string) =>
    Effect.flatMap(BoundRepository, (bound) =>
      bound === undefined
        ? line(cwd, ["rev-parse", "--absolute-git-dir"])
        : Effect.succeed(bound.gitDir),
    );

  /**
   * The repository of the submodule at `dir`, when Git keeps it in `modules` of the repository
   * above. Null for one that keeps its own `.git` folder, which the agent may have written.
   */
  const bind = Effect.fn("NestedInspection.bind")(
    function* (dir: string, parentGitDir: string) {
      const workTree = yield* fileSystem.realPath(dir);
      const gitFile = path.join(workTree, ".git");
      if (yield* Effect.isSuccess(fileSystem.readLink(gitFile))) return null;
      const target = parseGitfileTarget(yield* fileSystem.readFileString(gitFile));
      if (target === undefined) return null;
      const gitDir = yield* fileSystem.realPath(path.resolve(workTree, target));
      const modules = path.join(yield* fileSystem.realPath(parentGitDir), "modules");
      if (!contains(modules, gitDir)) return null;
      const commonDir = yield* fileSystem.readFileString(path.join(gitDir, "commondir")).pipe(
        Effect.flatMap((common) => fileSystem.realPath(path.resolve(gitDir, common.trim()))),
        Effect.orElseSucceed(() => gitDir),
      );
      return { gitDir, commonDir, workTree } satisfies RepositoryBinding;
    },
    Effect.orElseSucceed(() => null),
  );

  /** The populated repositories the index at `cwd` links to, with paths from its root. */
  const nested = Effect.fn("NestedInspection.nested")(function* (cwd: string) {
    const files = yield* listGitlinks((args) => git(cwd, args));
    if (files.length === 0) return [];
    const root = yield* line(cwd, ["rev-parse", "--show-toplevel"]);
    const gitDir = yield* gitDirOf(cwd);
    const found = yield* Effect.forEach(
      files,
      Effect.fnUntraced(
        function* (file) {
          const folder = path.join(root, file);
          if (!(yield* fileSystem.exists(path.join(folder, ".git")))) return null;
          // A link above it would lead Git to files elsewhere.
          const inPlace = (yield* fileSystem.realPath(folder)) === folder;
          return { file, cwd: folder, repository: inPlace ? yield* bind(folder, gitDir) : null };
        },
        Effect.orElseSucceed(() => null),
      ),
      { concurrency: 8 },
    );
    return found.filter((entry) => entry !== null);
  });

  const ownSubmodules = Effect.fn("NestedInspection.ownSubmodules")(function* (cwd: string) {
    const here = yield* fileSystem.realPath(cwd).pipe(Effect.orElseSucceed(() => cwd));
    return (yield* nested(cwd)).flatMap(({ cwd: folder, repository }): Array<OwnSubmodule> =>
      repository !== null && contains(here, folder) ? [{ cwd: folder, repository }] : [],
    );
  });

  const status = (cwd: string, env?: NodeJS.ProcessEnv) =>
    git(
      cwd,
      ["status", "--porcelain=v1", "--untracked-files=normal", "--ignore-submodules=dirty"],
      env,
    );

  /**
   * Whether the repository at `cwd` has no uncommitted work, read through a git folder of Fox's
   * own, so that none of the repository's settings apply. False also when that cannot be told.
   */
  const isCleanWithoutItsSettings = Effect.fn("NestedInspection.isCleanWithoutItsSettings")(
    function* (cwd: string) {
      const root = yield* line(cwd, ["rev-parse", "--show-toplevel"]);
      const file = (name: string) =>
        line(root, ["rev-parse", "--git-path", name]).pipe(
          Effect.map((found) => path.resolve(root, found)),
        );
      const head = yield* line(root, ["rev-parse", "--verify", "HEAD"]);
      const settings = yield* git(root, ["config", "--local", "--null", "--list"]);
      const gitDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fox-nested-look-" });
      for (const folder of ["refs", "objects", "info"]) {
        yield* fileSystem.makeDirectory(path.join(gitDir, folder));
      }
      yield* fileSystem.writeFileString(path.join(gitDir, "HEAD"), `${head}\n`);
      const sha256 = head.length === 64;
      yield* fileSystem.writeFileString(
        path.join(gitDir, "config"),
        [
          `[core]\nrepositoryformatversion = ${sha256 ? 1 : 0}\nbare = false\n`,
          ...(sha256 ? ["[extensions]\nobjectFormat = sha256\n"] : []),
          "[core]\n",
          ...settings.split("\0").flatMap((entry) => {
            const [name = "", value = "true"] = entry.split("\n");
            return HARMLESS_SETTING.test(name) && /^\w+$/.test(value)
              ? [`${name.slice("core.".length)} = ${value}\n`]
              : [];
          }),
        ].join(""),
      );
      for (const name of ["info/exclude", "info/sparse-checkout"]) {
        yield* fileSystem.copyFile(yield* file(name), path.join(gitDir, name)).pipe(Effect.ignore);
      }
      const index = path.join(gitDir, "index");
      yield* fileSystem.copyFile(yield* file("index"), index);
      // An old index makes Git compare contents and not trust times the agent can set.
      yield* fileSystem.utimes(index, 1, 1);
      const env = {
        GIT_DIR: gitDir,
        GIT_COMMON_DIR: gitDir,
        GIT_WORK_TREE: root,
        GIT_INDEX_FILE: index,
        GIT_OBJECT_DIRECTORY: yield* file("objects"),
        GIT_OPTIONAL_LOCKS: "0",
      };
      if ((yield* status(root, env)) !== "") return false;
      const links = yield* listGitlinks((args) => git(root, args, env));
      const inside = yield* Effect.forEach(links, (link) =>
        fileSystem.exists(path.join(root, link, ".git")),
      );
      return !inside.includes(true);
    },
    Effect.scoped,
    Effect.provideService(BoundRepository, undefined),
    Effect.orElseSucceed(() => false),
  );

  /** Repositories nested at `cwd` that hold uncommitted work, or that cannot be checked. */
  const withWork: (cwd: string) => Effect.Effect<ReadonlyArray<string>, E> = Effect.fn(
    "NestedInspection.withWork",
  )(function* (cwd: string) {
    const found = yield* Effect.forEach(
      yield* nested(cwd),
      ({ file, cwd: folder, repository }) =>
        (repository === null
          ? isCleanWithoutItsSettings(folder)
          : status(folder).pipe(
              Effect.flatMap((changes) =>
                changes === ""
                  ? Effect.map(withWork(folder), (below) => below.length === 0)
                  : Effect.succeed(false),
              ),
              Effect.provideService(BoundRepository, repository),
              Effect.orElseSucceed(() => false),
            )
        ).pipe(Effect.map((clean) => (clean ? [] : [file]))),
      { concurrency: 4 },
    );
    return found.flat();
  });

  return { bind, ownSubmodules, isCleanWithoutItsSettings, withWork };
};
