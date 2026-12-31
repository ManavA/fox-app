import {
  GitCommandError,
  type GitAddToProjectInput,
  type GitUndoAddToProjectInput,
} from "@t3tools/contracts/git";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { withGitCheckoutLease } from "../workspace/workspaceLease.ts";

export const inspect = Effect.fnUntraced(function* (operation: string, cwd: string) {
  const git = yield* GitVcsDriver.GitVcsDriver;
  const fs = yield* FileSystem.FileSystem;
  const fail = (detail: string) => new GitCommandError({ operation, command: "git", cwd, detail });
  const run = (args: readonly string[], allowNonZeroExit = false) =>
    git
      .execute({ operation, cwd, args, allowNonZeroExit, timeoutMs: 60_000 })
      .pipe(Effect.map(({ stdout, exitCode }) => ({ text: stdout.trimEnd(), exitCode })));
  const real = (path: string) => fs.realPath(path).pipe(Effect.orElseSucceed(() => path));
  const root = yield* real((yield* run(["rev-parse", "--show-toplevel"])).text);
  const store = yield* real(
    (yield* run(["rev-parse", "--path-format=absolute", "--git-common-dir"])).text,
  );
  const head = run(["rev-parse", "--verify", "HEAD^{commit}"]).pipe(Effect.map((it) => it.text));
  return { run, fail, root, store, head, branch: git.readCurrentBranch(cwd) };
});

/** Merges the committed work of a folder copy into the branch that is open in the project folder. */
export const add = Effect.fn("GitCopyBack.add")(function* <R>(
  input: GitAddToProjectInput,
  beforeCheckout: Effect.Effect<void, GitCommandError, R>,
) {
  const copy = yield* inspect("GitCopyBack.add", input.cwd);
  const project = yield* inspect("GitCopyBack.add", input.projectCwd);
  if (copy.store !== project.store || copy.root === project.root) {
    return yield* copy.fail("This folder is not a copy of the project.");
  }
  return yield* withGitCheckoutLease(
    project.root,
    Effect.gen(function* () {
      if ((yield* copy.branch) !== input.expectedBranch) {
        return yield* copy.fail("The branch of the copy changed. Refresh Changes.");
      }
      if ((yield* copy.run(["status", "--porcelain=v1", "--untracked-files=normal"])).text !== "") {
        return yield* copy.fail("Commit the changes of the copy first.");
      }
      const branch = yield* project.branch;
      if (branch === null) return yield* project.fail("Check out a branch in the project first.");
      const before = yield* project.head;
      const theirs = yield* copy.head;
      const merged = yield* project.run(
        ["merge-tree", "--write-tree", "--name-only", "--no-messages", before, theirs],
        true,
      );
      const [tree = "", ...conflicts] = merged.text.split("\n").filter(Boolean);
      if (merged.exitCode === 1) return { branch, before, after: before, files: 0, conflicts };
      if (merged.exitCode !== 0) return yield* project.fail("Git could not compare the branches.");
      yield* beforeCheckout;
      const ahead = yield* project.run(["merge-base", "--is-ancestor", before, theirs], true);
      const known = yield* project.run(["merge-base", "--is-ancestor", theirs, before], true);
      const after =
        known.exitCode === 0
          ? before
          : ahead.exitCode === 0
            ? theirs
            : (yield* project.run([
                "commit-tree",
                tree,
                "-p",
                before,
                "-p",
                theirs,
                "-m",
                `Merge ${input.expectedBranch ?? "a folder copy"} into ${branch}`,
              ])).text;
      // Git refuses this whole step when it would touch a file that has unsaved work.
      if (after !== before) yield* project.run(["merge", "--ff-only", "--no-autostash", after]);
      const files = (yield* project.run(["diff", "--name-only", "-z", before, after, "--"])).text
        .split("\0")
        .filter(Boolean).length;
      return { branch, before, after, files, conflicts: [] };
    }),
  );
});

/** Moves the branch back, only while nothing came after the merge. */
export const undo = Effect.fn("GitCopyBack.undo")(function* <R>(
  input: GitUndoAddToProjectInput,
  beforeCheckout: Effect.Effect<void, GitCommandError, R>,
) {
  const project = yield* inspect("GitCopyBack.undo", input.cwd);
  yield* withGitCheckoutLease(
    project.root,
    Effect.gen(function* () {
      const moved =
        (yield* project.branch) !== input.expectedBranch || (yield* project.head) !== input.after;
      const older = yield* project.run(
        ["merge-base", "--is-ancestor", input.before, input.after],
        true,
      );
      if (moved || older.exitCode !== 0) {
        return yield* project.fail(
          "The branch moved after the files were added. Nothing was undone.",
        );
      }
      yield* beforeCheckout;
      yield* project.run(["reset", "--keep", input.before]);
    }),
  );
});
