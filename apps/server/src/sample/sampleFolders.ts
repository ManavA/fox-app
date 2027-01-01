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
      "user.email=fox@localhost",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--no-verify",
      "--message",
      message,
    ]);
  });
  const begin = (cwd: string) => run(cwd, ["init", "--initial-branch=main"]);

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

  const removeFiles = Effect.fn("SampleFolders.removeFiles")(function* (made: MadeFolder) {
    const root = made.workspaceRoot;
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
    if (made.hasGit && left.every((entry) => entry === ".git")) {
      yield* fileSystem.remove(path.join(root, ".git"), { recursive: true, force: true });
    }
    const isGone = yield* removeEmpty(root);
    if (isGone && made.madeParent) yield* removeEmpty(path.dirname(root));
    return isGone ? null : root;
  });

  const deleteProject = Effect.fn("SampleFolders.deleteProject")(function* (projectId: ProjectId) {
    if (Option.isNone(yield* projects.getById(projectId))) return;
    yield* projects.delete({
      commandId: CommandId.make(`sample-project-remove:${yield* random.uuidV4()}`),
      projectId,
      force: true,
    });
  });
  const hasProject = Effect.fnUntraced(function* (projectId: ProjectId, workspaceRoot: string) {
    return (
      Option.isSome(yield* projects.getById(projectId)) && (yield* fileSystem.exists(workspaceRoot))
    );
  });

  /** Removes the folder copies of chats. Git refuses one with work that is in no commit. */
  const removeCopies = Effect.fn("SampleFolders.removeCopies")(
    function* (workspaceRoot: string) {
      const { stdout } = yield* run(workspaceRoot, ["worktree", "list", "--porcelain"]);
      const copies = stdout
        .split("\n")
        .filter((line) => line.startsWith("worktree "))
        .slice(1);
      yield* Effect.forEach(copies, (line) =>
        run(workspaceRoot, ["worktree", "remove", line.slice("worktree ".length)]).pipe(
          Effect.catch((error) => Effect.logInfo("A copy of the sample stays.", error)),
        ),
      );
    },
    (effect) => Effect.ignore(effect),
  );

  return {
    claimFolder,
    writeFile,
    begin,
    commit,
    addProject,
    deleteProject,
    hasProject,
    removeCopies,
    removeFiles,
  };
});
