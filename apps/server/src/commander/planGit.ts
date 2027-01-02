import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { PlanChangeTrigger, PlanLook } from "@t3tools/contracts/commander";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { ServerConfig } from "../config.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { checkEnvironment } from "../checkEnvironment.ts";
import { type ExecuteGitInput, GitVcsDriver, RepositoryHooks } from "../vcs/GitVcsDriver.ts";

export class PlanGitError extends Schema.TaggedError<PlanGitError>()("PlanGitError", {
  problem: Schema.Literals(["unreachable", "no-branch", "git", "moved"]),
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}
const fail = (problem: NonNullable<PlanLook["problem"]>, detail: string) =>
  new PlanGitError({ problem, detail });

const NETWORK_TIMEOUT_MS = 30_000;
const planRef = (planId: string) => `refs/fox/plans/${planId}`;
const lines = (text: string) => text.split("\0").filter((line) => line !== "");

export const makePlanGit = Effect.gen(function* () {
  const git = yield* GitVcsDriver;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig;
  const projects = yield* ProjectService.ProjectService;
  const copies = path.join(config.stateDir, "plan-checks");
  const environment = yield* HostProcess.Environment;
  const usual = checkEnvironment(environment);
  /** Takes the server's own variables away from Git where files of a project come into play. */
  const withoutSecrets = Object.fromEntries(
    Object.keys(environment).flatMap((name) => (name in usual ? [] : [[name, undefined]])),
  );

  const execute = (cwd: string, args: ReadonlyArray<string>, options?: Partial<ExecuteGitInput>) =>
    git
      .execute({
        operation: "commander.git",
        cwd,
        args: ["-c", "core.fsmonitor=false", ...args],
        timeoutMs: 120_000,
        env: withoutSecrets,
        ...options,
      })
      .pipe(
        // A hook, of the repository or of Git's settings, can run files that an agent committed.
        Effect.provideService(RepositoryHooks, { _tag: "none" }),
        Effect.mapError((error) => fail("git", error.detail)),
      );
  const line = (cwd: string, args: ReadonlyArray<string>, options?: Partial<ExecuteGitInput>) =>
    execute(cwd, args, options).pipe(Effect.map(({ stdout }) => stdout.trim()));
  const optional = (cwd: string, args: ReadonlyArray<string>, options?: Partial<ExecuteGitInput>) =>
    execute(cwd, args, { allowNonZeroExit: true, ...options }).pipe(
      Effect.map(({ exitCode, stdout }) => (exitCode === 0 ? stdout.trim() : "")),
    );

  /** The project's folder, when it can be reached now. A drive of another computer can be gone. */
  const folderOf = Effect.fn("planGit.folderOf")(function* (
    projectId: ProjectId,
    /** The folder a person said yes to. An agent can give a project another one. */
    approved?: string,
  ) {
    const project = yield* projects
      .getById(projectId)
      .pipe(Effect.mapError((error) => fail("git", error.message)));
    if (Option.isNone(project)) return yield* fail("unreachable", "The project is gone from Fox.");
    const folder = project.value.workspaceRoot;
    if (approved !== undefined && folder !== approved) {
      return yield* fail(
        "moved",
        `${project.value.title} is now in ${folder}. The plan was made for ${approved}.`,
      );
    }
    const there = yield* fs.stat(folder).pipe(
      Effect.map((info) => info.type === "Directory"),
      Effect.orElseSucceed(() => false),
      Effect.timeoutOption("10 seconds"),
      Effect.map(Option.getOrElse(() => false)),
    );
    if (!there) return yield* fail("unreachable", `${folder} cannot be reached.`);
    return folder;
  });
  const branches = Effect.fn("planGit.branches")(function* (folder: string) {
    const refs = yield* line(folder, [
      "for-each-ref",
      "--count=200",
      "--format=%(refname)",
      "refs/heads",
      "refs/remotes/origin",
    ]);
    return refs.split("\n").flatMap<{ name: string; commits: "local" | "pushed" }>((ref) => {
      if (ref.startsWith("refs/heads/"))
        return [{ name: ref.slice("refs/heads/".length), commits: "local" as const }];
      if (ref.startsWith("refs/remotes/origin/") && ref !== "refs/remotes/origin/HEAD") {
        return [{ name: ref.slice("refs/remotes/origin/".length), commits: "pushed" as const }];
      }
      return [];
    });
  });
  /** The branch the folder is on, or nothing for a folder without Git or off every branch. */
  const branchOf = (folder: string) =>
    optional(folder, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const commitOf = (folder: string, name: string) =>
    optional(folder, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${name}^{commit}`]);

  /** Where the branch is now, asked of `origin` or read in the folder. */
  const headOf = Effect.fn("planGit.headOf")(function* (when: PlanChangeTrigger) {
    const folder = yield* folderOf(when.project, when.folder);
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
      env: {},
    }).pipe(Effect.mapError((error) => fail("unreachable", error.detail)));
    const head = found.stdout.split(/\s/u)[0] ?? "";
    return head === ""
      ? yield* fail("no-branch", `There is no branch ${when.branch} on origin.`)
      : head;
  });

  /** Gets the branch's commits without moving any branch or remote branch of the person. */
  const bring = Effect.fn("planGit.bring")(function* (
    planId: string,
    when: PlanChangeTrigger,
    to: string,
  ) {
    const folder = yield* folderOf(when.project, when.folder);
    if (when.commits === "local" || (yield* commitOf(folder, planRef(planId))) === to) {
      return folder;
    }
    yield* execute(
      folder,
      [
        "fetch",
        "--no-tags",
        "--no-write-fetch-head",
        // Otherwise the clone's own rule moves the person's origin/<branch> too.
        "--refmap=",
        "origin",
        `+refs/heads/${when.branch}:${planRef(planId)}`,
      ],
      { timeoutMs: 5 * 60_000, env: {} },
    ).pipe(
      // Two fetches into one reference refuse each other, and then the other one brought it.
      Effect.catch((error) =>
        Effect.filterOrFail(
          commitOf(folder, planRef(planId)),
          (there) => there === to,
          () => fail("unreachable", error.detail),
        ),
      ),
    );
    if ((yield* commitOf(folder, to)) === "") {
      return yield* fail("unreachable", `${when.branch} moved again while Fox fetched it.`);
    }
    return folder;
  });

  /** Where a folder lies in its repository, so that two projects of one repository are seen. */
  const placeOf = Effect.fn("planGit.placeOf")(function* (folder: string) {
    const [repository = "", prefix = ""] = (yield* execute(folder, [
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
      "--show-prefix",
    ])).stdout.split("\n");
    return { repository, prefix };
  });

  const removeCopy = (folder: string, copy: string) =>
    optional(folder, ["worktree", "remove", "--force", "--force", copy]).pipe(
      Effect.andThen(fs.remove(copy, { recursive: true, force: true })),
      // The folder of the run goes with its last copy.
      Effect.andThen(fs.remove(path.dirname(copy))),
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
    /** `restore` puts the commit's own files back after a command that may have changed them. */
    use: (cwd: string, restore: Effect.Effect<void, PlanGitError>) => Effect.Effect<A, E, R>,
  ) => {
    const copy = path.join(copies, name);
    return Effect.acquireUseRelease(
      Effect.gen(function* () {
        const prefix = yield* line(folder, ["rev-parse", "--show-prefix"]);
        yield* removeCopy(folder, copy);
        // Another project of the run can remove the empty folder of the run at the same moment.
        // With the copy's own folder in it, it stays.
        yield* fs.makeDirectory(copy, { recursive: true }).pipe(
          Effect.retry({ times: 20 }),
          Effect.mapError((error) => fail("git", error.message)),
        );
        yield* execute(folder, ["worktree", "add", "--force", "--detach", copy, commit]).pipe(
          Effect.onError(() => removeCopy(folder, copy)),
        );
        return path.join(copy, prefix);
      }),
      (cwd) =>
        Effect.gen(function* () {
          if ((yield* commitOf(cwd, "HEAD")) !== commit) {
            return yield* fail("git", "The copy is not at the commit to check.");
          }
          return yield* use(
            cwd,
            Effect.asVoid(execute(cwd, ["reset", "--hard", "--quiet", commit])),
          );
        }),
      () => removeCopy(folder, copy),
    );
  };

  const isBasedOn = (folder: string, base: string, commit: string) =>
    execute(folder, ["merge-base", "--is-ancestor", base, commit], {
      allowNonZeroExit: true,
    }).pipe(Effect.map(({ exitCode }) => exitCode === 0));

  return {
    folderOf,
    branches,
    branchOf,
    headOf,
    bring,
    placeOf,
    forget: (folder: string, planId: string) =>
      Effect.ignore(optional(folder, ["update-ref", "-d", planRef(planId)])),
    /** Whether anything in this part of the repository differs between two commits. */
    differs: (folder: string, from: string, to: string) =>
      execute(folder, ["diff", "--quiet", from, to, "--", "."], { allowNonZeroExit: true }).pipe(
        Effect.flatMap(({ exitCode, stderr }) =>
          exitCode === 0 || exitCode === 1
            ? Effect.succeed(exitCode === 1)
            : Effect.fail(fail("git", stderr.trim() || `Git diff exited with status ${exitCode}.`)),
        ),
      ),
    commitOf,
    inCleanCopy,
    /** The newest commit that changed this part of the repository. */
    lastChange: (folder: string, head: string) =>
      optional(folder, ["rev-list", "--max-count=1", head, "--", "."]),
    /** A commit with both, on no branch. Empty when they do not go together by themselves. */
    joined: Effect.fn("planGit.joined")(function* (folder: string, base: string, commit: string) {
      if (yield* isBasedOn(folder, base, commit)) return commit;
      const tree = yield* optional(folder, ["merge-tree", "--write-tree", base, commit]);
      if (tree === "") return "";
      const fox = ["-c", "user.name=Fox", "-c", "user.email=fox@localhost"];
      const parents = ["-p", base, "-p", commit];
      return yield* optional(folder, [
        ...fox,
        "commit-tree",
        "--no-gpg-sign",
        tree,
        ...parents,
        "-m",
        "Check",
      ]);
    }),
    /**
     * Whether the project has what a commit brought: merging it would change nothing. So it counts
     * too when the person squashed or picked it.
     */
    contains: Effect.fn("planGit.contains")(function* (folder: string, commit: string) {
      if (yield* isBasedOn(folder, commit, "HEAD")) return true;
      // Git before 2.38 cannot tell, and then only a real merge counts.
      const merged = yield* optional(folder, ["merge-tree", "--write-tree", "HEAD", commit]);
      return merged !== "" && merged === (yield* optional(folder, ["rev-parse", "HEAD^{tree}"]));
    }),
    parentOf: (folder: string, commit: string) => commitOf(folder, `${commit}~1`),
    isBasedOn,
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
