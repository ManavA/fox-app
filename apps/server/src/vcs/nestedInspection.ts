/**
 * Looks inside the repositories nested in a work folder. An agent can rewrite a nested `.git` file
 * at any moment, so it is read once, checked, and Git is then told which repository to use.
 */
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import type * as FileSystem from "effect/FileSystem";
import type * as PlatformError from "effect/PlatformError";
import type * as Path from "effect/Path";

import { parseGitfileTarget } from "../project/worktreeContainer.ts";
import {
  type AgentFileError,
  isIrregular,
  isSameFolder,
  readGitText,
  readRegularFile,
  stampFolder,
} from "./agentFiles.ts";
import { BoundRepository, listGitlinks, SubmoduleMoved } from "./nestedRepositories.ts";

type RepositoryBinding = NonNullable<(typeof BoundRepository)["Service"]>;

export interface OwnSubmodule {
  readonly cwd: string;
  readonly repository: RepositoryBinding;
}

/**
 * What is at a gitlink: nothing, a repository Git keeps in `modules` of the one above, one with a
 * `.git` folder of its own, or something else, such as a folder that is being replaced.
 */
type NestedFolder =
  | { readonly kind: "empty" }
  | { readonly kind: "missing" }
  | { readonly kind: "separate" }
  | { readonly kind: "unclear" }
  | { readonly kind: "own"; readonly repository: RepositoryBinding };

const LOOK_TIMEOUT = "10 seconds";
const ALL_LOOKS_TIMEOUT_MS = 30_000;
const MAX_INDEX_BYTES = 512 * 1024 * 1024;

export interface SubmodulePlace {
  readonly cwd: string;
  /** Its own repository, or null when no submodule is there. */
  readonly look: Effect.Effect<OwnSubmodule | null, SubmoduleMoved>;
}

const MOVED_DELAY = "50 millis";
/** For a use of a place that failed because the folder moved meanwhile. */
export const retryMoved = <A, E extends { readonly _tag: string }, R>(
  use: Effect.Effect<A, E, R>,
) =>
  Effect.retry(use, {
    while: (error) => error._tag === "SubmoduleMoved",
    times: 10,
    schedule: Schedule.spaced(MOVED_DELAY).pipe(Schedule.jittered),
  });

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

  const hasModules = (gitDir: string) =>
    fileSystem.exists(path.join(gitDir, "modules")).pipe(Effect.orElseSucceed(() => true));

  const gitDirOf = (cwd: string) =>
    Effect.flatMap(BoundRepository, (bound) =>
      bound === undefined
        ? line(cwd, ["rev-parse", "--absolute-git-dir"])
        : Effect.succeed(bound.gitDir),
    );

  /**
   * The repository of the submodule at `dir`, when Git keeps it in `modules` of the repository
   * above. Null for one that keeps its own `.git` folder, which the agent may have written.
   * `root` is the work tree above; the folders between must not change while files are read.
   */
  const bind = Effect.fn("NestedInspection.bind")(
    function* (dir: string, parentGitDir: string, root = path.dirname(dir)) {
      const workTree = yield* fileSystem.realPath(dir);
      const above = yield* fileSystem.realPath(root);
      const between = path.relative(above, workTree).split(path.sep);
      const leading = between.map((_, index) => path.join(above, ...between.slice(0, index + 1)));
      const platform = yield* HostProcess.Platform;
      const folders = [
        ...((yield* BoundRepository)?.folders ?? []),
        // Not every macOS file system is known to note a rename on the folder itself.
        ...(yield* Effect.forEach(
          platform === "darwin" ? [above, ...leading] : leading,
          stampFolder,
        )),
      ];
      const target = parseGitfileTarget(
        (yield* readRegularFile(path.join(workTree, ".git"), {
          maxBytes: 1024 * 1024,
        })).toString("utf8"),
      );
      if (target === undefined) return null;
      const gitDir = yield* fileSystem.realPath(path.resolve(workTree, target));
      const modules = path.join(yield* fileSystem.realPath(parentGitDir), "modules");
      if (!contains(modules, gitDir)) return null;
      const commonDir = yield* readGitText(path.join(gitDir, "commondir")).pipe(
        Effect.flatMap((common) => fileSystem.realPath(path.resolve(gitDir, common.trim()))),
        Effect.orElseSucceed(() => gitDir),
      );
      return { gitDir, commonDir, workTree, folders } satisfies RepositoryBinding;
    },
    Effect.orElseSucceed(() => null),
  );

  /** What is at the gitlink `file` of the repository with work tree `root`. */
  const lookAt = Effect.fn("NestedInspection.lookAt")(
    function* (
      root: string,
      gitDir: string,
      file: string,
    ): Effect.fn.Return<NestedFolder, AgentFileError | PlatformError.PlatformError> {
      const folder = path.join(root, file);
      const entry = path.join(folder, ".git");
      if (!(yield* fileSystem.exists(entry))) {
        if (yield* Effect.isSuccess(fileSystem.readLink(folder))) return { kind: "unclear" };
        if (!(yield* fileSystem.exists(folder))) return { kind: "missing" };
        const before = yield* stampFolder(folder);
        const empty =
          !(yield* fileSystem.exists(entry)) &&
          (yield* fileSystem.realPath(folder)) === folder &&
          (yield* isSameFolder(before));
        return { kind: empty ? "empty" : "unclear" };
      }
      // A link above it would lead Git to files elsewhere.
      const inPlace = (yield* fileSystem.realPath(folder)) === folder;
      const repository = inPlace ? yield* bind(folder, gitDir, root) : null;
      if (repository !== null) return { kind: "own", repository };
      const separate = inPlace && (yield* fileSystem.stat(entry)).type === "Directory";
      return { kind: separate ? "separate" : "unclear" };
    },
    Effect.orElseSucceed((): NestedFolder => ({ kind: "unclear" })),
  );

  /** The gitlinks of the index at `cwd`, with paths from its root. */
  const gitlinksOf = Effect.fn("NestedInspection.gitlinksOf")(function* (cwd: string) {
    const files = yield* listGitlinks((args) => git(cwd, args));
    if (files.length === 0) return { files, root: cwd, gitDir: "" };
    const root = yield* line(cwd, ["rev-parse", "--show-toplevel"]);
    return { files, root, gitDir: yield* gitDirOf(cwd) };
  });

  /** The populated repositories the index at `cwd` links to, with paths from its root. */
  const nested = Effect.fn("NestedInspection.nested")(function* (cwd: string) {
    const { files, root, gitDir } = yield* gitlinksOf(cwd);
    const found = yield* Effect.forEach(
      files,
      (file) =>
        lookAt(root, gitDir, file).pipe(
          Effect.map((at) => ({
            file,
            cwd: path.join(root, file),
            empty: at.kind === "empty" || at.kind === "missing",
            repository: at.kind === "own" ? at.repository : null,
          })),
        ),
      { concurrency: 8 },
    );
    return found.filter(({ empty }) => !empty);
  });

  /**
   * What each gitlink below `cwd` leads to, looked at again for each use. Fails with
   * `SubmoduleMoved` while that is unclear. Without `modules` there is no submodule to find.
   */
  const submodulePlaces = Effect.fn("NestedInspection.submodulePlaces")(function* (cwd: string) {
    const here = yield* fileSystem.realPath(cwd).pipe(Effect.orElseSucceed(() => cwd));
    const { files, root, gitDir } = yield* gitlinksOf(cwd);
    if (files.length === 0 || !(yield* hasModules(gitDir))) return [];
    return files.flatMap((file): Array<SubmodulePlace> => {
      const folder = path.join(root, file);
      if (!contains(here, folder)) return [];
      const at = lookAt(root, gitDir, file);
      const look = at.pipe(
        // Between the two steps of a swap the folder is missing, so only several looks prove it.
        Effect.repeat({
          while: (found) => found.kind === "missing",
          times: 3,
          schedule: Schedule.spaced(MOVED_DELAY),
        }),
        Effect.flatMap((found) =>
          found.kind === "unclear"
            ? Effect.fail(new SubmoduleMoved())
            : Effect.succeed(
                found.kind === "own" ? { cwd: folder, repository: found.repository } : null,
              ),
        ),
      );
      return [{ cwd: folder, look }];
    });
  });

  const copy = (from: string, to: string) =>
    readRegularFile(from, { maxBytes: MAX_INDEX_BYTES }).pipe(
      Effect.tap((contents) => fileSystem.writeFile(to, contents)),
    );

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
  const isCleanWithoutItsSettings: (cwd: string) => Effect.Effect<boolean> = Effect.fn(
    "NestedInspection.isCleanWithoutItsSettings",
  )(
    function* (cwd: string) {
      for (const name of ["HEAD", "config"]) {
        if (yield* isIrregular(path.join(cwd, ".git", name))) return false;
      }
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
        yield* copy(yield* file(name), path.join(gitDir, name)).pipe(Effect.ignore);
      }
      const index = path.join(gitDir, "index");
      const indexFile = yield* file("index");
      const contents = yield* copy(indexFile, index);
      // A split index names the file that holds its other half.
      for (const name of yield* fileSystem.readDirectory(path.dirname(indexFile))) {
        const half = /^sharedindex\.([0-9a-f]+)$/.exec(name)?.[1];
        if (half !== undefined && contents.includes(Buffer.from(half, "hex"))) {
          yield* copy(path.join(path.dirname(indexFile), name), path.join(gitDir, name));
        }
      }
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
      // Those inside first: a status could wait on one of them for ever.
      for (const link of yield* listGitlinks((args) => git(root, args, env))) {
        const inner = path.join(root, link);
        if (!(yield* fileSystem.exists(path.join(inner, ".git")))) continue;
        if ((yield* fileSystem.realPath(inner)) !== inner) return false;
        if (!(yield* isCleanWithoutItsSettings(inner))) return false;
      }
      return (yield* status(root, env)) === "";
    },
    Effect.scoped,
    Effect.timeout(LOOK_TIMEOUT),
    Effect.provideService(BoundRepository, undefined),
    Effect.orElseSucceed(() => false),
  );

  interface NestedWork {
    readonly file: string;
    /** Git must not look at it: what is there was not checked, or can stop Git for ever. */
    readonly separate: boolean;
  }

  /** Repositories nested at `cwd` that hold uncommitted work, or that cannot be checked in time. */
  const withWork: (cwd: string) => Effect.Effect<ReadonlyArray<NestedWork>, E> = Effect.fn(
    "NestedInspection.withWork",
  )(function* (cwd: string) {
    const until = (yield* Clock.currentTimeMillis) + ALL_LOOKS_TIMEOUT_MS;
    const found = yield* Effect.forEach(
      yield* nested(cwd),
      Effect.fnUntraced(function* ({ file, cwd: folder, repository }) {
        const look =
          repository === null
            ? isCleanWithoutItsSettings(folder)
            : // Its own nested repositories first: a status could wait on one of them for ever.
              withWork(folder).pipe(
                Effect.flatMap((below) =>
                  below.length === 0
                    ? Effect.map(status(folder), (changes) => changes === "")
                    : Effect.succeed(false),
                ),
                Effect.provideService(BoundRepository, repository),
              );
        const left = Math.max(0, until - (yield* Clock.currentTimeMillis));
        const clean = yield* look.pipe(
          Effect.timeout(left),
          Effect.orElseSucceed(() => false),
        );
        return clean ? [] : [{ file, separate: repository === null }];
      }),
      { concurrency: 4 },
    );
    return found.flat();
  });

  return { bind, submodulePlaces, isCleanWithoutItsSettings, withWork };
};
