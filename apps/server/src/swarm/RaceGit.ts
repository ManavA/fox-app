import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { makeNestedInspection } from "../vcs/nestedInspection.ts";
import * as NestedRepositories from "../vcs/nestedRepositories.ts";
import { GitVcsDriver, type ExecuteGitInput } from "../vcs/GitVcsDriver.ts";

const refusal = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

export const makeRaceGit = Effect.gen(function* () {
  const git = yield* GitVcsDriver;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const run = (cwd: string, args: ReadonlyArray<string>, options?: Partial<ExecuteGitInput>) =>
    git.execute({ operation: "race.git", cwd, args, ...options }).pipe(
      Effect.mapError((error) => refusal(error.message)),
      Effect.flatMap((result) =>
        result.stdoutTruncated
          ? Effect.fail(refusal("These changes are too large to compare."))
          : Effect.succeed(result.stdout),
      ),
    );
  const { withWork } = makeNestedInspection({
    git: (cwd, args, env) =>
      run(cwd, args, { maxOutputBytes: Infinity, ...(env === undefined ? {} : { env }) }),
    fileSystem: fs,
    path,
  });
  const head = (cwd: string) =>
    run(cwd, ["rev-parse", "--verify", "HEAD^{commit}"]).pipe(
      Effect.map((value) => value.trim()),
      Effect.mapError(() =>
        refusal("Choose a Git repository with an initial commit to start a race."),
      ),
    );
  const cleanBase = Effect.fn("RaceGit.cleanBase")(function* (cwd: string) {
    const base = yield* head(cwd);
    // First, since Git's own status can wait for ever on a repository an agent planted.
    const nested = yield* withWork(cwd);
    if (
      nested.length > 0 ||
      (yield* run(cwd, ["status", "--porcelain=v1", "--untracked-files=normal"])) !== ""
    ) {
      return yield* refusal("Commit or stash the changes in this checkout, then try again.");
    }
    return base;
  });

  const treeOf = Effect.fn("RaceGit.treeOf")(function* (cwd: string) {
    const root = (yield* run(cwd, ["rev-parse", "--show-toplevel"])).trimEnd();
    const scratch = yield* fs
      .makeTempDirectoryScoped({ prefix: "race-index-" })
      .pipe(Effect.mapError((error) => refusal(error.message)));
    const env = { GIT_INDEX_FILE: path.join(scratch, "index") };
    yield* run(root, ["read-tree", "HEAD"], { env });
    yield* NestedRepositories.addAll((args, options) =>
      run(root, args, { ...options, env, maxOutputBytes: Infinity }),
    );
    return (yield* run(root, ["write-tree"], { env })).trim();
  }, Effect.scoped);

  const snapshot = Effect.fn("RaceGit.snapshot")(function* (cwd: string, base: string) {
    const tree = yield* treeOf(cwd);
    const output = yield* run(cwd, [
      "diff",
      "--numstat",
      "-z",
      "--no-ext-diff",
      "--no-renames",
      base,
      tree,
      "--",
    ]);
    const records = output.split("\0").filter(Boolean);
    const lines = records.reduce((sum, record) => {
      const [added, removed] = record.split("\t", 2);
      return sum + (Number(added) || 0) + (Number(removed) || 0);
    }, 0);
    return { tree, files: records.length, lines };
  });

  const hasDiscardableWork = Effect.fn("RaceGit.hasDiscardableWork")(function* (
    cwd: string,
    base: string,
  ) {
    if ((yield* withWork(cwd)).length > 0) return true;
    const status = yield* run(cwd, [
      "status",
      "--porcelain=v1",
      "--ignored=matching",
      "--untracked-files=normal",
    ]);
    if (status !== "") return true;
    const changes = yield* run(cwd, ["diff", "--name-only", "--no-ext-diff", base, "HEAD", "--"]);
    return changes !== "";
  });

  const apply = Effect.fn("RaceGit.apply")(function* (
    cwd: string,
    base: string,
    tree: string,
    reverse: boolean,
  ) {
    const root = (yield* run(cwd, ["rev-parse", "--show-toplevel"])).trimEnd();
    const patch = yield* run(
      root,
      [
        "diff",
        "--binary",
        "--full-index",
        "--no-ext-diff",
        "--no-textconv",
        "--no-renames",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        base,
        tree,
        "--",
      ],
      { maxOutputBytes: 16 * 1024 * 1024 },
    );
    if (patch !== "") {
      yield* run(
        root,
        ["apply", "--binary", "--whitespace=nowarn", ...(reverse ? ["--reverse"] : []), "-"],
        { stdin: patch },
      );
    }
  });
  const keep = Effect.fn("RaceGit.keep")(function* (cwd: string, base: string, tree: string) {
    if ((yield* cleanBase(cwd)) !== base) {
      return yield* refusal(
        "This branch moved after the race started. Review the worker's changes before applying them.",
      );
    }
    yield* apply(cwd, base, tree, false);
  });
  const undo = Effect.fn("RaceGit.undo")(function* (cwd: string, base: string, tree: string) {
    const staged = yield* run(cwd, ["diff", "--cached", "--name-only", "HEAD", "--"]);
    if ((yield* head(cwd)) !== base || staged !== "" || (yield* treeOf(cwd)) !== tree) {
      return yield* refusal(
        "This checkout changed after keeping the result. Undo would overwrite your work.",
      );
    }
    yield* apply(cwd, base, tree, true);
  });
  const rootOf = (cwd: string) =>
    run(cwd, ["rev-parse", "--show-toplevel"]).pipe(Effect.map((root) => root.trimEnd()));
  return { rootOf, cleanBase, treeOf, snapshot, hasDiscardableWork, keep, undo };
});
