import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  CommitsLeftOut,
  WorktreeMcpFailure,
  type WorktreeMcpCommitInput,
  type WorktreeMcpCommitResult,
} from "@t3tools/contracts/worktreeMcp";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as BotChats from "../bots/BotChats.ts";
import { readGitText } from "../vcs/agentFiles.ts";
import * as ServerConfig from "../config.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { parseGitfileTarget } from "../project/worktreeContainer.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SuperAgentMode from "../superAgent/SuperAgentMode.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { BoundRepository } from "../vcs/nestedRepositories.ts";
import * as VcsStatusBroadcaster from "../vcs/VcsStatusBroadcaster.ts";
import { PAUSED_OPERATION_STATES } from "../vcs/worktreeRemoval.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";
import { makeIsManagedWorktreePath } from "../worktreesDirectory.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";

const COMMIT_TIMEOUT_MS = 10 * 60_000;
const COMMIT_HOOKS = [
  "pre-commit",
  "prepare-commit-msg",
  "commit-msg",
  "post-commit",
  "reference-transaction",
  "post-index-change",
];
const MAX_FILE_NAMES = 50;
/** A worktree's own settings may say which files it shows, and nothing that starts a program. */
const HARMLESS_WORKTREE_SETTING =
  /^(?:core\.(?:bare|sparsecheckout|sparsecheckoutcone|worktree)|index\.sparse)$/;

const LeftOut = Schema.fromJsonString(Schema.Struct(CommitsLeftOut));
const encodeLeftOut = Schema.encodeEffect(LeftOut);
const decodeLeftOut = Schema.decodeEffect(LeftOut);

/** Files that by their name hold keys, without the samples people share on purpose. */
const holdsSecrets = (file: string) => {
  const name = file.slice(file.lastIndexOf("/") + 1);
  return (
    /^(?:\.env(?:\..+)?|.+\.env|id_(?:rsa|dsa|ecdsa|ed25519)|.+\.(?:pem|p12|pfx|jks|keystore))$/i.test(
      name,
    ) && !/\b(?:example|sample|template|dist|defaults?)\b/i.test(name)
  );
};
const leftOutSecrets = (files: ReadonlyArray<string>) =>
  `Fox left out new files that can hold secrets: ${files.join(", ")}. Name one in \`paths\` to commit it.`;

const refuse = (message: string) => new WorktreeMcpFailure({ code: "invalid_request", message });
const failed = (prefix: string) =>
  Effect.mapError(
    (error: { readonly message: string }) =>
      new WorktreeMcpFailure({
        code: "operation_failed",
        message: `${prefix}: ${"detail" in error ? String(error.detail) : error.message}`,
      }),
  );
const changed = refuse(
  "This worktree's Git files are not as Fox made them, so Fox does not commit here. Tell the person.",
);

/** What Fox left out of a thread's commits, kept for the line that shows the worker. */
export const makeCommitsLeftOut = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const folder = path.join(stateDir, "commits-left-out");
  const fileOf = (threadId: ThreadId) => path.join(folder, `${encodeURIComponent(threadId)}.json`);
  const read = (threadId: ThreadId) =>
    fs.readFileString(fileOf(threadId)).pipe(
      Effect.flatMap(decodeLeftOut),
      Effect.orElseSucceed((): CommitsLeftOut => ({})),
    );
  return {
    read,
    add: Effect.fn("WorktreeCommits.addLeftOut")(function* (
      threadId: ThreadId,
      leftOut: CommitsLeftOut,
    ) {
      const before = yield* read(threadId);
      const hooks = new Set([...(before.hooksNotRun ?? []), ...(leftOut.hooksNotRun ?? [])]);
      yield* fs.makeDirectory(folder, { recursive: true });
      yield* fs.writeFileString(
        fileOf(threadId),
        yield* encodeLeftOut({
          ...before,
          ...leftOut,
          ...(hooks.size === 0 ? {} : { hooksNotRun: [...hooks] }),
        }),
      );
    }),
  };
});

export class WorktreeCommits extends Context.Service<
  WorktreeCommits,
  {
    readonly commit: (
      scope: McpInvocationScope,
      input: WorktreeMcpCommitInput,
    ) => Effect.Effect<WorktreeMcpCommitResult, WorktreeMcpFailure>;
  }
>()("t3/mcp/WorktreeCommits") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const superAgent = yield* SuperAgentMode.SuperAgentMode;
  const bots = yield* BotChats.BotChats;
  const settings = yield* ServerSettings.ServerSettingsService;
  const statuses = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
  const platform = yield* HostProcess.Platform;
  const isManagedWorktreePath = yield* makeIsManagedWorktreePath;
  const commitsLeftOut = yield* makeCommitsLeftOut;

  const read = (cwd: string, args: ReadonlyArray<string>) =>
    git
      .execute({ operation: "WorktreeCommits.read", cwd, args: [...args], allowNonZeroExit: true })
      .pipe(Effect.map(({ exitCode, stdout }) => (exitCode === 0 ? stdout : "")));

  const isLink = (target: string) => Effect.isSuccess(fs.readLink(target));
  /** Whether a part of `segments` below `folder` is a link. */
  const hasLink = Effect.fnUntraced(function* (folder: string, segments: ReadonlyArray<string>) {
    let target = folder;
    for (const segment of segments) {
      target = path.join(target, segment);
      if (yield* isLink(target)) return true;
    }
    return false;
  });

  /** The worktree's repository, when its files are as Fox made them. */
  const verify = Effect.fn("WorktreeCommits.verify")(function* (
    worktreePath: string,
    workspaceRoot: string,
    branch: string,
  ) {
    const workTree = yield* fs.realPath(worktreePath);
    const gitFile = path.join(workTree, ".git");
    const target = parseGitfileTarget(yield* readGitText(gitFile));
    if (target === undefined || (yield* isLink(gitFile))) return yield* changed;
    const gitDir = path.resolve(workTree, target);
    const worktrees = path.dirname(gitDir);
    const commonDir = yield* fs.realPath(
      (yield* read(workspaceRoot, [
        "rev-parse",
        "--path-format=absolute",
        "--git-common-dir",
      ])).replace(/\n$/, ""),
    );
    const named = (file: string) =>
      readGitText(path.join(gitDir, file)).pipe(
        Effect.flatMap((text) => fs.realPath(path.resolve(gitDir, text.trim()))),
      );
    if (
      (yield* isLink(gitDir)) ||
      path.basename(worktrees) !== "worktrees" ||
      (yield* isLink(worktrees)) ||
      (yield* fs.realPath(path.dirname(worktrees))) !== commonDir ||
      (yield* named("commondir")) !== commonDir ||
      (yield* named("gitdir")) !== gitFile
    ) {
      return yield* changed;
    }
    const ref = ["refs", "heads", ...branch.split("/")];
    for (const file of [
      "HEAD",
      "index",
      "commondir",
      "gitdir",
      "COMMIT_EDITMSG",
      "config.worktree",
    ]) {
      if (yield* isLink(path.join(gitDir, file))) return yield* changed;
    }
    if (
      (yield* hasLink(gitDir, ["logs", "HEAD"])) ||
      (yield* hasLink(commonDir, ref)) ||
      (yield* hasLink(commonDir, ["logs", ...ref]))
    ) {
      return yield* changed;
    }
    const ownSettings = path.join(gitDir, "config.worktree");
    if (yield* fs.exists(ownSettings)) {
      const names = yield* git.execute({
        operation: "WorktreeCommits.settings",
        cwd: workspaceRoot,
        args: ["config", "--file", ownSettings, "--null", "--name-only", "--list"],
      });
      if (names.stdout.split("\0").some((name) => name && !HARMLESS_WORKTREE_SETTING.test(name))) {
        return yield* changed;
      }
    }
    for (const state of PAUSED_OPERATION_STATES) {
      if (yield* fs.exists(path.join(gitDir, state))) {
        return yield* refuse(
          "A merge, rebase or similar operation is in progress in this worktree. Finish or stop it first.",
        );
      }
    }
    return { gitDir, commonDir, workTree };
  });

  const chosenPaths = (workTree: string, paths: ReadonlyArray<string>) =>
    Effect.forEach(paths, (chosen) => {
      const relative = path.relative(workTree, path.resolve(workTree, chosen));
      const segments = relative.split(path.sep);
      return segments[0] === ".." || path.isAbsolute(relative) || chosen.includes("\0")
        ? Effect.fail(refuse(`'${chosen}' is outside this worktree.`))
        : segments.some((segment) => segment.toLowerCase() === ".git")
          ? Effect.fail(refuse(`'${chosen}' belongs to Git.`))
          : Effect.succeed(segments.join("/"));
    }).pipe(
      // The top itself means every changed file.
      Effect.map((chosen) => (chosen.includes("") ? undefined : chosen)),
    );

  const names = (workTree: string, args: ReadonlyArray<string>) =>
    read(workTree, [...args, "-z"]).pipe(Effect.map((list) => list.split("\0").filter(Boolean)));
  const untracked = (workTree: string) =>
    names(workTree, ["ls-files", "--others", "--exclude-standard"]);
  const newSecretFiles = (workTree: string) =>
    Effect.zipWith(
      untracked(workTree),
      names(workTree, ["diff", "--cached", "--name-only", "--no-renames", "--diff-filter=A"]),
      (loose, staged) => [...new Set([...loose, ...staged])].filter(holdsSecrets).toSorted(),
    );
  const changedFiles = (workTree: string) =>
    Effect.zipWith(
      untracked(workTree),
      names(workTree, ["diff", "--name-only", "--no-renames", "HEAD"]),
      (loose, tracked) => [...new Set([...loose, ...tracked])],
    );

  /** Which hooks of the repository a commit would run. */
  const commitHooks = Effect.fnUntraced(function* (workTree: string) {
    const folder = path.resolve(
      workTree,
      (yield* read(workTree, ["rev-parse", "--git-path", "hooks"])).replace(/\n$/, ""),
    );
    const files = yield* Effect.filter(COMMIT_HOOKS, (name) =>
      fs.stat(path.join(folder, name)).pipe(
        Effect.map(
          (info) => info.type === "File" && (platform === "win32" || (info.mode & 0o111) !== 0),
        ),
        Effect.orElseSucceed(() => false),
      ),
    );
    const events = (yield* read(workTree, [
      "config",
      "--null",
      "--get-regexp",
      "^hook\\..*\\.event$",
    ]))
      .split("\0")
      .map((entry) => entry.slice(entry.indexOf("\n") + 1));
    return COMMIT_HOOKS.filter((name) => files.includes(name) || events.includes(name));
  });

  const commit: WorktreeCommits["Service"]["commit"] = Effect.fn("WorktreeCommits.commit")(
    function* (scope, input) {
      if (scope.thread === undefined || !scope.capabilities.has("worktree")) {
        return yield* new WorktreeMcpFailure({
          code: "capability_denied",
          message: "Only an agent in a Fox chat can commit in the chat's worktree.",
        });
      }
      const { threadId } = scope.thread;
      const { thread } = yield* threads
        .getThreadRecords(threadId, [])
        .pipe(failed("The chat could not be read"));
      const { worktreePath, branch, lineage } = thread;
      if (thread.deletedAt !== null || thread.archivedAt !== null) {
        return yield* refuse("This chat is closed.");
      }
      if (worktreePath === null || branch === null) {
        return yield* refuse(
          "This chat has no worktree of its own, so Fox does not commit for it. Commit with git.",
        );
      }
      const parent =
        lineage.parentThreadId === null
          ? null
          : yield* threads
              .getThreadShell(lineage.parentThreadId)
              .pipe(failed("The chat that leads this one could not be read"));
      if (lineage.relationshipToParent === "subagent" && parent?.worktreePath === worktreePath) {
        return yield* refuse("You share this folder with the chat that leads you. It commits.");
      }
      const modes = yield* SuperAgentMode.effective(superAgent, bots, thread);
      if (modes.interactionMode === "plan" || modes.runtimeMode === "approval-required") {
        return yield* refuse(
          "The person wants to approve what this chat changes, so Fox does not commit for it. Commit with git.",
        );
      }
      if (!(yield* isManagedWorktreePath(worktreePath))) {
        return yield* refuse("Fox did not make this worktree. Commit with git.");
      }
      const project = yield* projects
        .getById(thread.projectId)
        .pipe(failed("The project could not be read"));
      if (Option.isNone(project)) return yield* refuse("The project was not found.");
      if (
        !(yield* fs.exists(path.join(worktreePath, ".git")).pipe(Effect.orElseSucceed(() => false)))
      ) {
        return yield* refuse(
          "This chat's folder is not one Git worktree. Commit in each repository with git.",
        );
      }
      const repository = yield* verify(worktreePath, project.value.workspaceRoot, branch).pipe(
        Effect.catchTags({
          AgentFileError: () => Effect.fail(changed),
          PlatformError: () => Effect.fail(changed),
          GitCommandError: () => Effect.fail(changed),
        }),
      );
      const { workTree } = repository;
      const filePaths =
        input.paths === undefined ? undefined : yield* chosenPaths(workTree, input.paths);
      const runsHooks =
        TaskFolders.projectCommandsForAgent(
          thread.linkOrigin,
          modes,
          settings.managedPolicy?.limits?.maxRuntimeMode,
        ) === "permitted";

      return yield* Effect.gen(function* () {
        const head = (yield* read(workTree, ["symbolic-ref", "--quiet", "HEAD"])).trim();
        if (head !== `refs/heads/${branch}`) {
          return yield* refuse(
            `This worktree is not on its branch '${branch}'. Switch back to it, then commit.`,
          );
        }
        const skipped = runsHooks
          ? []
          : yield* commitHooks(workTree).pipe(
              // Else the reads see Git's hooks folder as switched off.
              Effect.provideService(GitVcsDriver.RepositoryHooks, { _tag: "all" }),
            );
        const signs =
          !runsHooks &&
          (yield* read(workTree, ["config", "--type=bool", "commit.gpgSign"])).trim() === "true";
        const [subject = "", ...body] = input.message.split("\n");
        const isIn = (file: string, chosen: string) => file.startsWith(`${chosen}/`);
        const secrets = (yield* newSecretFiles(workTree)).filter(
          (file) =>
            filePaths === undefined ||
            (!filePaths.includes(file) && filePaths.some((chosen) => isIn(file, chosen))),
        );
        const holdsSecret = (chosen: string) => secrets.some((file) => isIn(file, chosen));
        const stagedPaths =
          secrets.length === 0
            ? filePaths
            : [
                ...(filePaths ?? []).filter((chosen) => !holdsSecret(chosen)),
                ...(yield* changedFiles(workTree)).filter(
                  (file) =>
                    !secrets.includes(file) &&
                    (filePaths === undefined ||
                      filePaths.some((chosen) => holdsSecret(chosen) && isIn(file, chosen))),
                ),
              ];
        if (stagedPaths?.length === 0) {
          return yield* refuse(`There is nothing to commit. ${leftOutSecrets(secrets)}`);
        }
        const { commitSha } = yield* git.commit(workTree, subject.trimEnd(), body.join("\n"), {
          expectedBranch: branch,
          stage: {
            unverified: true,
            ...(stagedPaths === undefined ? {} : { filePaths: stagedPaths }),
          },
          timeoutMs: COMMIT_TIMEOUT_MS,
          unsigned: !runsHooks,
        });
        const files = (yield* read(workTree, [
          "diff-tree",
          "--root",
          "--no-commit-id",
          "--name-only",
          "--no-renames",
          "-r",
          "-z",
          commitSha,
        ]))
          .split("\0")
          .slice(0, -1);
        const leftOut: CommitsLeftOut = {
          ...(skipped.length === 0 ? {} : { hooksNotRun: skipped }),
          ...(signs ? { notSigned: true } : {}),
        };
        const result = {
          commit: commitSha,
          branch,
          files: files.length,
          fileNames: files.slice(0, MAX_FILE_NAMES),
        };
        return { result, leftOut, secrets };
      }).pipe(
        Effect.provideService(BoundRepository, repository),
        Effect.provideService(GitVcsDriver.RepositoryHooks, { _tag: runsHooks ? "all" : "none" }),
        Effect.catchTags({
          GitNothingToCommitError: () => Effect.fail(refuse("There is nothing to commit.")),
        }),
        Effect.catchTags({
          GitCommandError: (error) => failed("Git could not commit")(Effect.fail(error)),
        }),
        Effect.tap(({ leftOut }) =>
          Object.keys(leftOut).length === 0
            ? Effect.void
            : commitsLeftOut.add(threadId, leftOut).pipe(Effect.ignore({ log: true })),
        ),
        Effect.tap(() =>
          statuses.refreshLocalStatus(worktreePath).pipe(Effect.ignore({ log: true })),
        ),
        Effect.map(({ result, leftOut, secrets }) => {
          const notes = [
            ...(secrets.length === 0 ? [] : [leftOutSecrets(secrets)]),
            ...(leftOut.hooksNotRun === undefined
              ? []
              : [
                  `This repository's commit hooks did not run: ${leftOut.hooksNotRun.join(", ")}. Fox runs them only for chats with Full access, because you can edit what they start. Run the same checks yourself.`,
                ]),
            ...(leftOut.notSigned === undefined
              ? []
              : [
                  "This commit is not signed. Fox signs with the person's key only for chats with Full access.",
                ]),
          ];
          return notes.length === 0
            ? result
            : { ...result, ...leftOut, note: `${notes.join(" ")} Say this in your result.` };
        }),
      );
    },
  );

  return WorktreeCommits.of({ commit });
});

export const layer = Layer.effect(WorktreeCommits, make);
