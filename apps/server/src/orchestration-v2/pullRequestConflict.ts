import * as Effect from "effect/Effect";

import { GitVcsDriver } from "../vcs/GitVcsDriver.ts";

export interface PullRequestConflict {
  readonly files: ReadonlyArray<string>;
  /** The newest commits of the base that touched those files. */
  readonly commits: ReadonlyArray<{ readonly sha: string; readonly subject: string }>;
}

const COMMITS = 3;
const SUBJECT_LENGTH = 100;

/** Tries the merge in Git's object store only. Null when this clone shows no conflict. */
export const readPullRequestConflict = Effect.fn("readPullRequestConflict")(function* (input: {
  readonly cwd: string;
  readonly number: number;
  readonly baseBranch: string;
  readonly headSha: string;
}) {
  const git = yield* GitVcsDriver;
  const { cwd } = input;
  const run = (args: ReadonlyArray<string>) =>
    git.execute({ operation: "pullRequestConflict", cwd, args, allowNonZeroExit: true });
  const base = yield* git.fetchRefCommit({ cwd, ref: `refs/heads/${input.baseBranch}` });
  const head = yield* git
    .resolveCommit({ cwd, revision: input.headSha })
    .pipe(Effect.catch(() => git.fetchRefCommit({ cwd, ref: `refs/pull/${input.number}/head` })));
  const merge = yield* run([
    "merge-tree",
    "--write-tree",
    "--name-only",
    "--no-messages",
    "-z",
    base.commitSha,
    head.commitSha,
  ]);
  if (merge.exitCode !== 1) return null;
  const files = merge.stdout
    .split("\0")
    .slice(1)
    .filter((file) => file !== "");
  if (files.length === 0) return null;
  const log = yield* run([
    "log",
    `--max-count=${COMMITS}`,
    "--no-merges",
    "--format=%h %s",
    base.commitSha,
    `^${head.commitSha}`,
    "--",
    ...files.map((file) => `:(top,literal)${file}`),
  ]);
  const commits = log.stdout
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const [sha = ""] = line.split(" ", 1);
      return { sha, subject: line.slice(sha.length + 1, sha.length + 1 + SUBJECT_LENGTH) };
    });
  return { files, commits } satisfies PullRequestConflict;
});
