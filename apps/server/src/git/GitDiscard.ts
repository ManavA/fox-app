import {
  GitCommandError,
  type GitDiscardInput,
  type GitDiscardedFile,
  type GitUndoDiscardInput,
} from "@t3tools/contracts/git";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { withGitCheckoutLease } from "../workspace/workspaceLease.ts";
import { inspect } from "./GitCopyBack.ts";

const open = Effect.fnUntraced(function* (
  operation: string,
  input: { readonly cwd: string; readonly expectedBranch: string | null },
) {
  const checkout = yield* inspect(operation, input.cwd);
  const git = (args: readonly string[], allowNonZeroExit = false) =>
    checkout.run(["-C", checkout.root, "--literal-pathspecs", ...args], allowNonZeroExit);
  const entry = Effect.fnUntraced(function* (path: string) {
    const lines = (yield* git(["ls-files", "--stage", "-z", "--", path])).text
      .split("\0")
      .filter(Boolean);
    const [line] = lines;
    if (line === undefined) return null;
    const [mode = "", object = "", stage] = line.slice(0, line.indexOf("\t")).split(" ");
    if (lines.length > 1 || stage !== "0" || line.slice(line.indexOf("\t") + 1) !== path) {
      return yield* checkout.fail(`${path} is not one plain file or has a conflict.`);
    }
    if (mode === "160000") return yield* checkout.fail(`${path} is a repository of its own.`);
    return { mode, object };
  });
  const setEntry = (path: string, value: { mode: string; object: string } | null) =>
    value === null
      ? git(["update-index", "--force-remove", "--", path])
      : git(["update-index", "--add", "--cacheinfo", `${value.mode},${value.object},${path}`]);
  const inHead = (path: string) =>
    git(["ls-tree", "--name-only", "-z", "HEAD", "--", path], true).pipe(
      Effect.map(({ text }) => text !== ""),
    );
  const checkBranch = Effect.gen(function* () {
    if ((yield* checkout.branch) !== input.expectedBranch) {
      return yield* checkout.fail("The branch changed. Refresh Changes.");
    }
  });
  const fs = yield* FileSystem.FileSystem;
  const { join } = yield* Path.Path;
  const removeFile = (path: string) =>
    fs
      .remove(join(checkout.root, path), { force: true })
      .pipe(Effect.mapError(() => checkout.fail(`${path} could not be removed.`)));
  return { ...checkout, removeFile, git, entry, setEntry, inHead, checkBranch };
});

/** Puts files back to the last commit. Git keeps what they held, so `undo` can bring it back. */
export const discard = Effect.fn("GitDiscard.discard")(function* <R>(
  input: GitDiscardInput,
  beforeCheckout: Effect.Effect<void, GitCommandError, R>,
) {
  const checkout = yield* open("GitDiscard.discard", input);
  return yield* withGitCheckoutLease(
    checkout.root,
    Effect.gen(function* () {
      yield* checkout.checkBranch;
      const staged = yield* Effect.forEach(input.paths, checkout.entry);
      yield* beforeCheckout;
      const files: GitDiscardedFile[] = [];
      for (const [index, path] of input.paths.entries()) {
        yield* checkout.git(["update-index", "--add", "--remove", "--", path]);
        files.push({ path, index: staged[index] ?? null, work: yield* checkout.entry(path) });
      }
      for (const { path, work } of files) {
        if (yield* checkout.inHead(path)) {
          yield* checkout.git(["restore", "--source=HEAD", "--staged", "--worktree", "--", path]);
        } else if (work !== null) {
          yield* checkout.git(["rm", "--force", "--quiet", "--", path]);
        }
      }
      return { files };
    }),
  );
});

/** Refuses when one of the files was changed again in the meantime. */
export const undo = Effect.fn("GitDiscard.undo")(function* <R>(
  input: GitUndoDiscardInput,
  beforeCheckout: Effect.Effect<void, GitCommandError, R>,
) {
  const checkout = yield* open("GitDiscard.undo", input);
  yield* withGitCheckoutLease(
    checkout.root,
    Effect.gen(function* () {
      yield* checkout.checkBranch;
      const paths = input.files.map(({ path }) => path);
      const status = yield* checkout.git([
        "status",
        "--porcelain=v1",
        "--untracked-files=all",
        "--ignored",
        "--",
        ...paths,
      ]);
      if (status.text !== "") {
        return yield* checkout.fail("The file changed after it was discarded. Nothing was undone.");
      }
      yield* beforeCheckout;
      for (const { path, index, work } of input.files) {
        yield* checkout.setEntry(path, work);
        if (work === null) yield* checkout.removeFile(path);
        else yield* checkout.git(["checkout-index", "--force", "--", path]);
        yield* checkout.setEntry(path, index);
      }
    }),
  );
});
