import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { GitVcsDriver } from "../vcs/GitVcsDriver.ts";

const MAX_FILES = 2_000;
const splitNames = (text: string) => text.split("\0").filter(Boolean);

/** Tells cheaply whether a checkout may have changed, and exactly whether it left a saved state. */
export const makeFileState = Effect.gen(function* () {
  const git = yield* GitVcsDriver;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const run = (cwd: string, args: ReadonlyArray<string>) =>
    git
      .execute({
        operation: "goals.fileState",
        cwd,
        args: ["-c", "core.fsmonitor=false", ...args],
        env: { GIT_OPTIONAL_LOCKS: "0" },
        maxOutputBytes: 4 * 1024 * 1024,
      })
      .pipe(Effect.map(({ stdout }) => stdout));
  const modifiedAt = (file: string) =>
    fs.stat(file).pipe(
      Effect.map(({ mtime, size }) => ({
        at: Option.match(mtime, { onNone: () => 0, onSome: (at) => at.getTime() }),
        size: Number(size),
      })),
      Effect.orElseSucceed(() => null),
    );

  /** The same text means the same files. Null when Git cannot say or too much changed. */
  const fingerprint = Effect.fn("goals.fingerprint")(
    function* (cwd: string) {
      const root = (yield* run(cwd, ["rev-parse", "--show-toplevel"])).trimEnd();
      const status = yield* run(root, [
        "status",
        "--porcelain=v1",
        "-z",
        "--no-renames",
        "--untracked-files=all",
      ]);
      const head = yield* run(root, ["rev-parse", "HEAD"]);
      const files = splitNames(status).map((entry) => entry.slice(3));
      if (files.length > MAX_FILES) return null;
      const stats = yield* Effect.forEach(files, (file) => modifiedAt(path.join(root, file)), {
        concurrency: 16,
      });
      return [head, status, ...stats.map((stat) => `${stat?.at}:${stat?.size}`)].join("\n");
    },
    Effect.orElseSucceed(() => null),
  );

  /** A file the saved state left out, such as a very large one, is no change unless it is newer. */
  const changedSince = Effect.fn("goals.changedSince")(
    function* (cwd: string, saved: string, savedAt: number, tree: string) {
      const root = (yield* run(cwd, ["rev-parse", "--show-toplevel"])).trimEnd();
      const names = (filter: string) =>
        run(root, [
          "diff",
          "--name-only",
          "-z",
          "--no-ext-diff",
          "--no-renames",
          `--diff-filter=${filter}`,
          saved,
          tree,
          "--",
        ]).pipe(Effect.map(splitNames));
      if ((yield* names("a")).length > 0) return true;
      const added = yield* names("A");
      if (added.length > MAX_FILES) return true;
      const stats = yield* Effect.forEach(added, (file) => modifiedAt(path.join(root, file)), {
        concurrency: 16,
      });
      return stats.some((stat) => stat === null || stat.at > savedAt);
    },
    Effect.orElseSucceed((): boolean | null => null),
  );
  return { fingerprint, changedSince };
});
