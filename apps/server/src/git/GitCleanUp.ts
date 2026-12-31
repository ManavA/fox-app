import type {
  GitCleanUpInput,
  GitCleanUpResult,
  GitCommandError,
  GitUndoCleanUpInput,
} from "@t3tools/contracts/git";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { withGitCheckoutLease } from "../workspace/workspaceLease.ts";
import { inspect } from "./GitCopyBack.ts";
import * as LocalFiles from "./localFiles.ts";

const worktrees = (list: string) =>
  list
    .split("\0\0")
    .filter(Boolean)
    .map((entry) => {
      const lines = entry.split("\0");
      const value = (name: string) =>
        lines.find((line) => line.startsWith(`${name} `))?.slice(name.length + 1) ?? null;
      return { path: value("worktree") ?? "", ref: value("branch") };
    });

/**
 * Deletes a branch whose work is merged, and the clean folder copy it is open in. Work that is
 * not in the merged commit, or not committed, keeps both. So do ignored files that no build tool
 * makes again, until the person agrees to lose exactly those.
 */
export const cleanUp = Effect.fn("GitCleanUp.cleanUp")(function* <R, S>(
  input: GitCleanUpInput,
  guards: {
    readonly keepFolder: (folder: string) => Effect.Effect<GitCleanUpResult["kept"], never, R>;
    readonly beforeRemoval: Effect.Effect<void, GitCommandError, S>;
  },
) {
  const git = yield* GitVcsDriver.GitVcsDriver;
  const fs = yield* FileSystem.FileSystem;
  const project = yield* inspect("GitCleanUp.cleanUp", input.cwd);
  const ref = `refs/heads/${input.branch}`;
  const real = (path: string) => fs.realPath(path).pipe(Effect.orElseSucceed(() => path));
  const nothing: GitCleanUpResult = { commit: null, upstream: null, folder: false, kept: null };
  const keep = (kept: GitCleanUpResult["kept"]) => ({ ...nothing, kept });

  const tip = (yield* project.run(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], true))
    .text;
  if (tip === "") return nothing;
  const main = (yield* project.run(
    ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"],
    true,
  )).text.replace(/^origin\//, "");
  if ([input.baseBranch, main, "main", "master"].includes(input.branch)) return keep("base");
  const merged = yield* project.run(["merge-base", "--is-ancestor", tip, input.mergedHead], true);
  if (tip !== input.mergedHead && merged.exitCode !== 0) return keep("unmerged");

  const places = worktrees((yield* project.run(["worktree", "list", "--porcelain", "-z"])).text);
  const open = places.findIndex((place) => place.ref === ref);
  const folder = places[open]?.path;
  const upstream =
    (yield* project.run(["rev-parse", "--abbrev-ref", `${input.branch}@{upstream}`], true)).text ||
    null;
  const drop = Effect.gen(function* () {
    if ((yield* project.run(["rev-parse", ref])).text !== tip) return keep("unmerged");
    yield* git.deleteLocalBranch({ cwd: project.root, refName: input.branch, force: true });
    return { commit: tip, upstream, folder: folder !== undefined, kept: null };
  });
  if (folder === undefined) return yield* drop;
  if (open === 0 || input.folder === null || (yield* real(input.folder)) !== (yield* real(folder)))
    return keep("open");
  const kept = yield* guards.keepFolder(folder);
  if (kept !== null) return keep(kept);
  return yield* withGitCheckoutLease(
    folder,
    Effect.gen(function* () {
      const copy = yield* inspect("GitCleanUp.cleanUp", folder);
      const status = yield* copy.run([
        "status",
        "--porcelain=v1",
        "--untracked-files=all",
        "--ignore-submodules=none",
      ]);
      if (status.text !== "" || (yield* LocalFiles.hidesEdits(folder))) return keep("uncommitted");
      if ((yield* copy.head) !== tip) return keep("unmerged");
      const own = LocalFiles.find(folder).pipe(
        Effect.map((localFiles) =>
          localFiles.count > 0 && localFiles.revision !== input.deleteLocalFiles
            ? { ...keep("local"), localFiles }
            : null,
        ),
      );
      const before = yield* own;
      if (before !== null) return before;
      yield* guards.beforeRemoval;
      // A program that this just stopped can have written its last file.
      const after = yield* own;
      if (after !== null) return after;
      yield* git.removeWorktree({ cwd: project.root, path: folder, force: false });
      return yield* drop;
    }),
  );
});

/** Brings the branch back. Its chat makes the folder copy again when it goes on. */
export const undo = Effect.fn("GitCleanUp.undo")(function* (input: GitUndoCleanUpInput) {
  const project = yield* inspect("GitCleanUp.undo", input.cwd);
  yield* project.run(["branch", "--no-track", "--", input.branch, input.commit]);
  if (input.upstream !== null)
    yield* project.run(["branch", `--set-upstream-to=${input.upstream}`, "--", input.branch], true);
});
