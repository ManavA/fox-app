import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";

import { parseGitfileTarget } from "../../project/worktreeContainer.ts";

const SEGMENT = /^(?!\.{1,2}$)[A-Za-z0-9._-]+$/u;

const parentOf = (path: string) => path.slice(0, path.lastIndexOf("/"));
const from = (folder: string, path: string) => (path.startsWith("/") ? path : `${folder}/${path}`);

/**
 * What a commit on `branch` writes outside the worktree `cwd`, on macOS and Linux. The read-only
 * files could point Git at hooks that later run outside the sandbox. `branch` must come from Fox:
 * an agent can write the worktree's HEAD.
 */
export const worktreeCommitAccess = Effect.fn("worktreeCommitAccess")(
  function* (fs: FileSystem.FileSystem, cwd: string, branch: string) {
    const segments = branch.split("/");
    if (segments.length < 2 || !segments.every((segment) => SEGMENT.test(segment))) {
      return undefined;
    }
    const target = parseGitfileTarget(yield* fs.readFileString(`${cwd}/.git`));
    if (target === undefined) return undefined;
    const gitDir = yield* fs.realPath(from(cwd, target));
    const worktrees = parentOf(gitDir);
    const common = parentOf(worktrees);
    const named = (file: string) =>
      fs
        .readFileString(`${gitDir}/${file}`)
        .pipe(Effect.flatMap((text) => fs.realPath(from(gitDir, text.trim()))));
    if (
      worktrees !== `${common}/worktrees` ||
      (yield* named("commondir")) !== common ||
      (yield* named("gitdir")) !== `${yield* fs.realPath(cwd)}/.git`
    ) {
      return undefined;
    }
    const folder = segments.slice(0, -1).join("/");
    const writable = [
      `${common}/objects`,
      `${common}/refs/heads/${folder}`,
      `${common}/logs/refs/heads/${folder}`,
    ];
    for (const path of writable) {
      // Packed branches leave no folder behind, and the sandbox can only open one that exists.
      yield* fs.makeDirectory(path, { recursive: true });
      if ((yield* fs.realPath(path)) !== path) return undefined;
    }
    return Object.fromEntries([
      ...[gitDir, ...writable].map((path) => [path, "write"] as const),
      ...["commondir", "gitdir", "config.worktree", "modules"].map(
        (file) => [`${gitDir}/${file}`, "read"] as const,
      ),
    ]);
  },
  // A plain checkout has a `.git` folder. Its agent asks before it commits.
  Effect.orElseSucceed(() => undefined),
);
