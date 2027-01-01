import { CommandId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { SampleProjectError } from "@t3tools/contracts/sampleProject";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ProjectService from "../project/ProjectService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";

const MAX_FOLDER_ATTEMPTS = 100;
const FOX_EMAIL = "fox@localhost";

/** What Fox made, so that removing it takes away exactly that. */
export interface MadeFolder {
  readonly workspaceRoot: string;
  readonly files: ReadonlyArray<string>;
  readonly hasGit: boolean;
  readonly madeParent: boolean;
}

export const makeSampleFolders = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const projects = yield* ProjectService.ProjectService;
  const random = yield* SecureRandom.SecureRandom;

  const run = (cwd: string, args: ReadonlyArray<string>) =>
    git.execute({ operation: "SampleFolders.git", cwd, args, timeoutMs: 30_000 });

  const claimFolder = Effect.fn("SampleFolders.claimFolder")(function* (
    parent: string,
    name: string,
  ) {
    for (let attempt = 1; attempt <= MAX_FOLDER_ATTEMPTS; attempt++) {
      const folder = path.join(parent, attempt === 1 ? name : `${name}-${attempt}`);
      const claimed = yield* fileSystem.makeDirectory(folder).pipe(
        Effect.as(true),
        Effect.catchIf(
          (error) => error.reason._tag === "AlreadyExists",
          () => Effect.succeed(false),
        ),
      );
      if (claimed) return folder;
    }
    return yield* new SampleProjectError({ reason: "failed", folder: parent });
  });

  const writeFile = Effect.fnUntraced(function* (folder: string, file: string, text: string) {
    const target = path.join(folder, file);
    yield* fileSystem.makeDirectory(path.dirname(target), { recursive: true });
    yield* fileSystem.writeFileString(target, text);
  });

  // The identity and the switches keep the person's Git settings, hooks and signing key out of it.
  const commit = Effect.fn("SampleFolders.commit")(function* (
    cwd: string,
    files: ReadonlyArray<string>,
    message: string,
  ) {
    yield* run(cwd, ["-c", "core.safecrlf=false", "add", "--force", "--", ...files]);
    yield* run(cwd, [
      "-c",
      "user.name=Fox",
      "-c",
      `user.email=${FOX_EMAIL}`,
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--no-verify",
      "--message",
      message,
      "--",
      ...files,
    ]);
  });
  const begin = (cwd: string) => run(cwd, ["init", "--initial-branch=main"]);

  const hasCommit = (folder: string) =>
    fileSystem.exists(path.join(folder, ".git")).pipe(
      Effect.flatMap((hasGit) =>
        hasGit
          ? run(folder, ["rev-parse", "--verify", "--quiet", "HEAD"]).pipe(
              Effect.as(true),
              Effect.orElseSucceed(() => false),
            )
          : Effect.succeed(false),
      ),
    );

  /** Whether main is checked out and the file is as it was last committed. */
  const isUntouched = Effect.fnUntraced(function* (folder: string, file: string) {
    const branch = yield* run(folder, ["branch", "--show-current"]);
    const open = yield* run(folder, ["status", "--porcelain", "--", file]);
    return branch.stdout.trim() === "main" && open.stdout.trim() === "";
  });

  /** Commits beside main that Fox did not make. What cannot be read counts as such. */
  const hasOwnCommits = (folder: string, where: string) =>
    run(folder, ["log", "--format=%ae", where, "--not", "main", "--"]).pipe(
      Effect.map(({ stdout }) =>
        stdout.split("\n").some((author) => author !== "" && author !== FOX_EMAIL),
      ),
      Effect.orElseSucceed(() => true),
    );

  const addProject = Effect.fn("SampleFolders.addProject")(function* (
    workspaceRoot: string,
    title: string,
  ) {
    const existing = yield* projects.getByWorkspaceRoot(workspaceRoot);
    if (Option.isSome(existing)) return existing.value.id;
    const id = yield* random.uuidV4();
    const project = yield* projects.create({
      commandId: CommandId.make(`sample-project:${id}`),
      projectId: ProjectId.make(id),
      title,
      workspaceRoot,
    });
    return project.id;
  });

  /** Removes a folder that has nothing in it, and says whether it is gone. */
  const removeEmpty = Effect.fnUntraced(function* (folder: string) {
    const entries = yield* fileSystem.readDirectory(folder).pipe(Effect.option);
    if (Option.isNone(entries)) return true;
    if (entries.value.length > 0) return false;
    yield* fileSystem.remove(folder, { recursive: true });
    return true;
  });

  /** Removes the folder copies of chats, and gives back those that have work in them. */
  const removeCopies = Effect.fn("SampleFolders.removeCopies")(function* (workspaceRoot: string) {
    const { stdout } = yield* run(workspaceRoot, ["worktree", "list", "--porcelain"]);
    const copies = stdout
      .split("\n")
      .filter((line) => line.startsWith("worktree "))
      .slice(1)
      .map((line) => line.slice("worktree ".length));
    const kept: Array<string> = [];
    for (const copy of copies) {
      if (!(yield* fileSystem.exists(copy))) continue;
      const isClean = yield* run(copy, ["status", "--porcelain", "--ignored"]).pipe(
        Effect.map((open) => open.stdout.trim() === ""),
        Effect.orElseSucceed(() => false),
      );
      const isGone =
        isClean &&
        !(yield* hasOwnCommits(copy, "HEAD")) &&
        (yield* run(workspaceRoot, ["worktree", "remove", copy]).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        ));
      if (!isGone) kept.push(copy);
    }
    return kept;
  });

  /** Removes what Fox made, and gives back the folders that stay. */
  const removeFiles = Effect.fn("SampleFolders.removeFiles")(function* (made: MadeFolder) {
    const root = made.workspaceRoot;
    const hasHistory = made.hasGit && (yield* hasCommit(root));
    const copies = hasHistory ? yield* removeCopies(root) : [];
    const keepsHistory =
      copies.length > 0 || (hasHistory && (yield* hasOwnCommits(root, "--branches")));
    yield* Effect.forEach(made.files, (file) =>
      fileSystem.remove(path.join(root, file), { force: true }),
    );
    const folders = new Set(made.files.map((file) => path.dirname(file)));
    yield* Effect.forEach(
      [...folders].filter((folder) => folder !== "."),
      (folder) => removeEmpty(path.join(root, folder)),
    );
    const left = yield* fileSystem
      .readDirectory(root)
      .pipe(Effect.orElseSucceed((): Array<string> => []));
    // The history stays with files that the person or an agent added.
    if (made.hasGit && !keepsHistory && left.every((entry) => entry === ".git")) {
      yield* fileSystem.remove(path.join(root, ".git"), { recursive: true, force: true });
    }
    const isGone = yield* removeEmpty(root);
    if (isGone && made.madeParent) yield* removeEmpty(path.dirname(root));
    return isGone ? copies : [...copies, root];
  });

  const deleteProject = Effect.fn("SampleFolders.deleteProject")(function* (projectId: ProjectId) {
    if (Option.isNone(yield* projects.getById(projectId))) return;
    yield* projects.delete({
      commandId: CommandId.make(`sample-project-remove:${yield* random.uuidV4()}`),
      projectId,
      force: true,
    });
  });
  const hasProject = (projectId: ProjectId) =>
    Effect.map(projects.getById(projectId), Option.isSome);

  return {
    claimFolder,
    writeFile,
    begin,
    commit,
    addProject,
    deleteProject,
    hasProject,
    hasCommit,
    isUntouched,
    removeFiles,
  };
});
