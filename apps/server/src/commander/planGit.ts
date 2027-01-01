import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { PlanBody, PlanLook } from "@t3tools/contracts/commander";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { ServerConfig } from "../config.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { type ExecuteGitInput, GitVcsDriver } from "../vcs/GitVcsDriver.ts";

export class PlanGitError extends Schema.TaggedError<PlanGitError>()("PlanGitError", {
  problem: Schema.Literals(["unreachable", "no-branch", "git"]),
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}
const fail = (problem: NonNullable<PlanLook["problem"]>, detail: string) =>
  new PlanGitError({ problem, detail });

const NETWORK_TIMEOUT_MS = 30_000;
const lines = (text: string) => text.split("\0").filter((line) => line !== "");

export const makePlanGit = Effect.gen(function* () {
  const git = yield* GitVcsDriver;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig;
  const projects = yield* ProjectService.ProjectService;
  const copies = path.join(config.stateDir, "plan-checks");

  const execute = (cwd: string, args: ReadonlyArray<string>, options?: Partial<ExecuteGitInput>) =>
    git
      .execute({ operation: "commander.git", cwd, args, timeoutMs: 120_000, ...options })
      .pipe(Effect.mapError((error) => fail("git", error.detail)));
  const line = (cwd: string, args: ReadonlyArray<string>, options?: Partial<ExecuteGitInput>) =>
    execute(cwd, args, options).pipe(Effect.map(({ stdout }) => stdout.trim()));
  const optional = (cwd: string, args: ReadonlyArray<string>, options?: Partial<ExecuteGitInput>) =>
    execute(cwd, args, { allowNonZeroExit: true, ...options }).pipe(
      Effect.map(({ exitCode, stdout }) => (exitCode === 0 ? stdout.trim() : "")),
    );

  /** The project's folder, when it can be reached now. A drive of another computer can be gone. */
  const folderOf = Effect.fn("planGit.folderOf")(function* (projectId: ProjectId) {
    const project = yield* projects
      .getById(projectId)
      .pipe(Effect.mapError((error) => fail("git", error.message)));
    if (Option.isNone(project)) return yield* fail("unreachable", "The project is gone from Fox.");
    const folder = project.value.workspaceRoot;
    const there = yield* fs.stat(folder).pipe(
      Effect.map((info) => info.type === "Directory"),
      Effect.orElseSucceed(() => false),
      Effect.timeoutOption("10 seconds"),
      Effect.map(Option.getOrElse(() => false)),
    );
    if (!there) return yield* fail("unreachable", `${folder} cannot be reached.`);
    return folder;
  });
  const commitOf = (folder: string, name: string) =>
    optional(folder, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${name}^{commit}`]);

  /** Where the branch is now, asked of `origin` or read in the folder. */
  const headOf = Effect.fn("planGit.headOf")(function* (when: PlanBody["when"]) {
    const folder = yield* folderOf(when.project);
    const ref = `refs/heads/${when.branch}`;
    if (when.commits === "local") {
      const head = yield* commitOf(folder, ref);
      return head === ""
        ? yield* fail("no-branch", `There is no branch ${when.branch} in ${folder}.`)
        : head;
    }
    if ((yield* optional(folder, ["remote", "get-url", "origin"])) === "") {
      return yield* fail("no-branch", `${folder} has no remote named origin.`);
    }
    const found = yield* execute(folder, ["ls-remote", "origin", ref], {
      timeoutMs: NETWORK_TIMEOUT_MS,
    }).pipe(Effect.mapError((error) => fail("unreachable", error.detail)));
    const head = found.stdout.split(/\s/u)[0] ?? "";
    return head === ""
      ? yield* fail("no-branch", `There is no branch ${when.branch} on origin.`)
      : head;
  });

  /** Gets the branch's commits without moving any branch or remote branch of the person. */
  const bring = Effect.fn("planGit.bring")(function* (planId: string, when: PlanBody["when"]) {
    const folder = yield* folderOf(when.project);
    if (when.commits === "local") return folder;
    yield* execute(
      folder,
      [
        "fetch",
        "--no-tags",
        "--no-write-fetch-head",
        "origin",
        `+refs/heads/${when.branch}:refs/fox/plans/${planId}`,
      ],
      { timeoutMs: 5 * 60_000 },
    ).pipe(Effect.mapError((error) => fail("unreachable", error.detail)));
    return folder;
  });

  const removeCopy = (folder: string, copy: string) =>
    optional(folder, ["worktree", "remove", "--force", "--force", copy]).pipe(
      Effect.andThen(fs.remove(copy, { recursive: true, force: true })),
      Effect.andThen(optional(folder, ["worktree", "prune"])),
      Effect.ignore,
    );

  /**
   * Runs `use` in a clean copy of the project at `commit`, in the same subfolder the project has in
   * its repository. A copy that a restart left behind is made anew.
   */
  const inCleanCopy = <A, E, R>(
    folder: string,
    commit: string,
    name: string,
    use: (cwd: string) => Effect.Effect<A, E, R>,
  ) => {
    const copy = path.join(copies, name);
    return Effect.acquireUseRelease(
      Effect.gen(function* () {
        const prefix = yield* line(folder, ["rev-parse", "--show-prefix"]);
        yield* removeCopy(folder, copy);
        yield* fs
          .makeDirectory(path.dirname(copy), { recursive: true })
          .pipe(Effect.mapError((error) => fail("git", error.message)));
        yield* execute(folder, ["worktree", "add", "--detach", copy, commit]).pipe(
          Effect.onError(() => removeCopy(folder, copy)),
        );
        return path.join(copy, prefix);
      }),
      (cwd) =>
        Effect.gen(function* () {
          if ((yield* commitOf(cwd, "HEAD")) !== commit) {
            return yield* fail("git", "The copy is not at the commit to check.");
          }
          return yield* use(cwd);
        }),
      () => removeCopy(folder, copy),
    );
  };

  return {
    folderOf,
    headOf,
    bring,
    commitOf,
    inCleanCopy,
    parentOf: (folder: string, commit: string) => commitOf(folder, `${commit}~1`),
    isBasedOn: (folder: string, base: string, commit: string) =>
      execute(folder, ["merge-base", "--is-ancestor", base, commit], {
        allowNonZeroExit: true,
      }).pipe(Effect.map(({ exitCode }) => exitCode === 0)),
    isUntouched: (copy: string) =>
      line(copy, ["status", "--porcelain", "--untracked-files=normal"]).pipe(
        Effect.map((status) => status === ""),
      ),
    changedFiles: Effect.fn("planGit.changedFiles")(function* (
      folder: string,
      from: string,
      to: string,
    ) {
      const { stdout } = yield* execute(folder, [
        "diff",
        "--name-status",
        "--no-renames",
        "-z",
        from,
        to,
      ]);
      const parts = lines(stdout);
      const files: Array<string> = [];
      const added = new Set<string>();
      for (let at = 0; at + 1 < parts.length; at += 2) {
        files.push(parts[at + 1]!);
        if (parts[at] === "A") added.add(parts[at + 1]!);
      }
      return { files, added };
    }),
    fileAt: (folder: string, commit: string, file: string) =>
      optional(folder, ["show", `${commit}:${file}`]),
  };
});
export type PlanGit = Effect.Success<typeof makePlanGit>;
