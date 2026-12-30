import {
  GitCommandError,
  type GitIndexEditInput,
  type GitIndexCommitInput,
  type GitIndexInput,
} from "@t3tools/contracts/git";
import * as Effect from "effect/Effect";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";

const withCheckout = Effect.fnUntraced(function* (operation: string, input: GitIndexInput) {
  const git = yield* GitVcsDriver.GitVcsDriver;
  const fail = (detail: string) =>
    new GitCommandError({ operation, command: "git", cwd: input.cwd, detail });
  const run = (args: readonly string[], allowNonZeroExit = false) =>
    git.execute({ operation, cwd: input.cwd, args, allowNonZeroExit, timeoutMs: 15_000 });
  const root = yield* run(["rev-parse", "--show-prefix"]);
  if (root.stdout.trim() !== "") {
    return yield* fail("Choose the root of the checkout.");
  }
  const branch = yield* git.readCurrentBranch(input.cwd);
  if (branch !== input.expectedBranch) {
    return yield* fail("The checkout branch changed. Refresh Changes.");
  }
  return { run, fail };
});

export const read = Effect.fn("GitIndex.read")(function* (input: GitIndexInput) {
  const { run } = yield* withCheckout("GitIndex.read", input);
  const result = yield* run(["diff", "--cached", "--name-only", "--no-renames", "-z", "--"]);
  return { paths: result.stdout.split("\0").filter(Boolean) };
});

export const edit = Effect.fn("GitIndex.edit")(function* (input: GitIndexEditInput) {
  const { run, fail } = yield* withCheckout("GitIndex.edit", input);
  if (
    input.path.includes("\0") ||
    input.path.startsWith("/") ||
    input.path.includes("\\") ||
    input.path.split("/").some((part) => part === "" || part === "." || part === "..")
  ) {
    return yield* fail("Choose a file in the checkout.");
  }
  if (input.staged) {
    yield* run(["--literal-pathspecs", "add", "-A", "--", input.path]);
    return;
  }
  const head = yield* run(["rev-parse", "--verify", "HEAD"], true);
  if (head.exitCode === 0) {
    yield* run(["--literal-pathspecs", "restore", "--staged", "--", input.path]);
  } else {
    yield* run([
      "--literal-pathspecs",
      "rm",
      "--cached",
      "-f",
      "--ignore-unmatch",
      "--",
      input.path,
    ]);
  }
});

export const commit = Effect.fn("GitIndex.commit")(function* (input: GitIndexCommitInput) {
  const git = yield* GitVcsDriver.GitVcsDriver;
  const { fail } = yield* withCheckout("GitIndex.commit", input);
  const { paths } = yield* read(input);
  const expected = new Set(input.paths);
  if (
    paths.length === 0 ||
    expected.size !== paths.length ||
    !paths.every((path) => expected.has(path))
  ) {
    return yield* fail("The staged files changed. Refresh Changes before committing.");
  }
  const [subject = "", ...lines] = input.message.trim().split("\n");
  if (!subject.trim() || input.message.length > 16_384) {
    return yield* fail("Enter a commit message up to 16,384 characters.");
  }
  yield* git
    .commit(input.cwd, subject.trim(), lines.join("\n").trim(), {
      expectedBranch: input.expectedBranch,
    })
    .pipe(
      Effect.catchTags({ GitNothingToCommitError: () => fail("There are no staged changes.") }),
    );
});
