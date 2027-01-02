import { CommandId, ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProjectCreateNewError } from "@t3tools/contracts/project";
import { GitCommandError, type GitManagerServiceError } from "@t3tools/contracts/git";
import type { ProjectScript } from "@t3tools/contracts/project";
import { VcsProcessSpawnError } from "@t3tools/contracts/vcs";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { foldLatinDiacritics, newProjectFolderName } from "@t3tools/shared/path";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import { isWithinRoot } from "../workspace/KnownWorkspaces.ts";
import { isFilesystemRoot } from "../worktreesDirectory.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as ProjectService from "./ProjectService.ts";

export class ScratchUnavailableError extends Schema.TaggedError<ScratchUnavailableError>()(
  "ScratchUnavailableError",
  {
    baseDir: Schema.String,
    repositoryRoot: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    if (this.repositoryRoot === undefined) {
      return "Chats without a project are not available on this environment.";
    }
    return `Chats without a project are off because the Fox home ${this.baseDir} is inside the Git repository ${this.repositoryRoot}. If that repository was created by mistake, move ${this.repositoryRoot}/.git out of the way; otherwise point T3CODE_HOME (or --base-dir) at a folder outside it. Then restart T3 Code.`;
  }
}

export class ScratchFolderError extends Schema.TaggedError<ScratchFolderError>()(
  "ScratchFolderError",
  {
    folder: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Failed to create the folder for chats without a project.";
  }
}

export class ScratchProjectError extends Schema.TaggedError<ScratchProjectError>()(
  "ScratchProjectError",
  {
    workspaceRoot: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Failed to create the project for chats without a project.";
  }
}

/** Where No project threads keep their folders, whether or not this T3 home allows them. */
export const scratchFolderRoot = (baseDir: string, path: Path.Path) =>
  path.resolve(baseDir, "scratch");

// The receipt of this command is what identifies the No project after its folder moved.
const scratchProjectCommandId = (projectId: string) =>
  CommandId.make(`scratch-project:${projectId}`);

export type ScratchError = ScratchUnavailableError | ScratchFolderError | ScratchProjectError;

// The spawner checks cwd before spawning, so NotFound from spawn itself means a missing executable.
const isMissingExecutable = (cause: unknown) =>
  PlatformError.isPlatformError(cause) &&
  cause.reason._tag === "NotFound" &&
  cause.reason.method === "spawn";

const isGitCommandError = Schema.is(GitCommandError);

export class NamedProjectFolderError extends Schema.TaggedError<NamedProjectFolderError>()(
  "NamedProjectFolderError",
  {
    folder: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return isGitCommandError(this.cause) && isMissingExecutable(this.cause.cause)
      ? "Git isn't installed on this computer. Install Git to create a project."
      : "Failed to create the project folder.";
  }
}

export class NamedProjectCreateError extends Schema.TaggedError<NamedProjectCreateError>()(
  "NamedProjectCreateError",
  {
    workspaceRoot: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Failed to create the project.";
  }
}

export type NamedProjectError =
  | NamedProjectFolderError
  | NamedProjectCreateError
  | ProjectCreateNewError;

export class ManagedProjectFolders extends Context.Service<
  ManagedProjectFolders,
  {
    readonly scratchRoot: Effect.Effect<Option.Option<string>>;
    /** Like scratchRoot, but waits out failed Git checks until Git answers. */
    readonly settledScratchRoot: Effect.Effect<Option.Option<string>>;
    /**
     * Points the No project and its threads at today's scratch folder when the data folder was
     * moved or renamed, even if a symlink keeps the old path working. Settles once per process; a
     * failed move, or one waiting for Scratch to be available, is tried again by the next caller.
     */
    readonly relocateScratchProject: Effect.Effect<void>;
    readonly ensureScratchProject: Effect.Effect<{ readonly projectId: ProjectId }, ScratchError>;
    readonly isScratchProject: (projectId: ProjectId) => Effect.Effect<boolean>;
    readonly folderForThread: (input: {
      readonly projectId: ProjectId;
      readonly threadId: ThreadId;
      readonly text: string;
    }) => Effect.Effect<Option.Option<string>, ScratchFolderError>;
    readonly namedProjectsRoot: string;
    /** Removes failed/cancelled creations' folders only while no project owns them. */
    readonly createNamedProject: (input: {
      readonly name: string;
      readonly parentPath?: string;
      /** Fails instead of adding a number when the name is taken. */
      readonly exactName?: boolean;
      readonly initializeGit?: boolean;
      readonly scripts?: readonly ProjectScript[];
    }) => Effect.Effect<
      {
        readonly projectId: ProjectId;
        readonly workspaceRoot: string;
        readonly commitError?: string;
      },
      NamedProjectError
    >;
  }
>()("t3/project/ManagedProjectFolders") {}

const folderWords = (text: string) =>
  foldLatinDiacritics(text)
    .toLowerCase()
    .replace(/['‘’]/g, "")
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .slice(0, 5)
    .join("-")
    .slice(0, 48)
    .replace(/-+$/, "");

const ICON_BACKGROUNDS = [
  "#dc2626",
  "#ea580c",
  "#d97706",
  "#16a34a",
  "#059669",
  "#0d9488",
  "#0891b2",
  "#0284c7",
  "#2563eb",
  "#4f46e5",
  "#7c3aed",
  "#9333ea",
  "#c026d3",
  "#db2777",
  "#e11d48",
] as const;

const MAX_NAMED_FOLDER_ATTEMPTS = 100;

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

// ProjectFaviconResolver finds assets/icon.svg on every clone.
function namedProjectIconSvg(name: string): string {
  const words = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const initials =
    words
      .slice(0, 2)
      .map((word) => Array.from(word)[0] ?? "")
      .join("")
      .toUpperCase() ||
    Array.from(name.trim())[0] ||
    "?";
  let hash = 0;
  for (const char of name) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  const background = ICON_BACKGROUNDS[hash % ICON_BACKGROUNDS.length];
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">`,
    `  <rect width="64" height="64" rx="14" fill="${background}"/>`,
    `  <text x="32" y="32" dy="0.35em" text-anchor="middle" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="${initials.length > 1 ? 26 : 32}" font-weight="600" fill="#ffffff">${escapeXml(initials)}</text>`,
    `</svg>`,
    "",
  ].join("\n");
}

function namedProjectReadme(name: string): string {
  return [
    `<img src="assets/icon.svg" width="64" height="64" alt="">`,
    "",
    `# ${name}`,
    "",
    "Created in Fox.",
    "",
  ].join("\n");
}

function describeNamedProjectFailure(
  error: NamedProjectFolderError | NamedProjectCreateError,
  literalName: boolean,
): ProjectCreateNewError {
  const { cause } = error;
  const folder = error._tag === "NamedProjectFolderError" ? error.folder : error.workspaceRoot;
  const details = literalName ? { folder } : {};
  if (PlatformError.isPlatformError(cause)) {
    const code = (cause.reason.cause as NodeJS.ErrnoException | undefined)?.code;
    if (literalName && (code === "ENOSPC" || code === "EDQUOT"))
      return new ProjectCreateNewError({
        ...details,
        reason: "failed",
        folderFailure: "disk-full",
        message: "The disk is full.",
      });
    if (literalName && code === "ENAMETOOLONG")
      return new ProjectCreateNewError({
        ...details,
        reason: "bad-name",
        message: "This folder name is too long.",
      });
    if (
      cause.reason._tag === "PermissionDenied" ||
      code === "EROFS" ||
      (!literalName &&
        /EACCES|EPERM|EROFS|permission denied|read-only/i.test(String(cause.reason.cause ?? "")))
    )
      return new ProjectCreateNewError({
        ...details,
        reason: "no-permission",
        message: literalName
          ? `Fox cannot write in ${folder}.`
          : "Fox may not write in this folder.",
      });
    if (cause.reason._tag === "NotFound" || (literalName && code === "ENOTDIR"))
      return new ProjectCreateNewError({
        ...details,
        reason: "no-parent",
        message: "This folder does not exist.",
      });
  }
  if (isGitCommandError(cause) && isMissingExecutable(cause.cause))
    return new ProjectCreateNewError({ ...details, reason: "no-git", message: error.message });
  return new ProjectCreateNewError({ ...details, reason: "failed", message: error.message });
}

const GIT_HAS_NO_NAME =
  /unable to auto-detect email address|no (?:name|email) was given|empty ident name/i;

function describeCommitFailure(stderr: string): string {
  const lines = stderr
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.at(-1) ?? "Git could not make the first commit.";
}

const settledProbeRetry = Schedule.exponential("1 second").pipe(
  Schedule.modifyDelay(({ duration }) =>
    Effect.succeed(Duration.min(duration, Duration.minutes(1))),
  ),
);

const isVcsProcessSpawnError = Schema.is(VcsProcessSpawnError);

const isGitMissing = (error: GitManagerServiceError) =>
  error._tag === "GitManagerError" &&
  isVcsProcessSpawnError(error.cause) &&
  PlatformError.isPlatformError(error.cause.cause) &&
  error.cause.cause.reason._tag === "NotFound";

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const settings = yield* ServerSettings.ServerSettingsService;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const gitWorkflow = yield* GitWorkflow.GitWorkflowService;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const projects = yield* ProjectService.ProjectService;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
  const random = yield* SecureRandom.SecureRandom;

  // Non-recursive mkdir atomically claims a name; racers move on after AlreadyExists.
  const claimFreeFolder = Effect.fnUntraced(function* <E>(
    folderFor: (attempt: number) => Effect.Effect<Option.Option<string>, E>,
    onError: (folder: string, cause: PlatformError.PlatformError) => E,
    isOwned: (folder: string) => Effect.Effect<boolean, E> = () => Effect.succeed(false),
  ) {
    for (let attempt = 1; ; attempt++) {
      const folder = yield* folderFor(attempt);
      if (Option.isNone(folder)) return folder;
      const claimed = yield* fileSystem.makeDirectory(folder.value).pipe(
        Effect.as(true),
        Effect.catchIf(
          (error) => error.reason._tag === "AlreadyExists",
          () => Effect.succeed(false),
        ),
        Effect.mapError((cause) => onError(folder.value, cause)),
      );
      if (!claimed) continue;
      const release = fileSystem.remove(folder.value).pipe(Effect.ignoreCause);
      const owned = yield* isOwned(folder.value).pipe(Effect.onError(() => release));
      if (!owned) return folder;
      yield* release;
    }
  });

  // Scratch inside a checkout would inherit its git status and checkpoints; require a data dir outside work trees.
  const [probe, invalidate] = yield* Effect.cachedInvalidateWithTTL(
    gitWorkflow.repositoryRoot(config.baseDir).pipe(
      Effect.catchIf(isGitMissing, () => Effect.succeed(null)),
      Effect.flatMap(
        (repositoryRoot): Effect.Effect<Result.Result<string, ScratchUnavailableError>> => {
          if (repositoryRoot === null) {
            return Effect.succeed(Result.succeed(scratchFolderRoot(config.baseDir, path)));
          }
          const unavailable = new ScratchUnavailableError({
            baseDir: config.baseDir,
            repositoryRoot,
          });
          return Effect.logWarning(unavailable.message).pipe(Effect.as(Result.fail(unavailable)));
        },
      ),
    ),
    // A failed git check (say, a timeout on a busy machine) is not an answer; ask again next time.
    Exit.match({ onSuccess: () => Duration.infinity, onFailure: () => Duration.zero }),
  );
  const scratchProbe = probe.pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterrupts(cause)
        ? Effect.interrupt
        : Effect.succeed(Result.fail(new ScratchUnavailableError({ baseDir: config.baseDir }))),
    ),
    Effect.onInterrupt(() => invalidate),
  );
  // A symlinked scratch folder lets the No project live at either the link or its target.
  const scratchProjectRoot = (root: string) =>
    fileSystem.realPath(root).pipe(
      Effect.flatMap((target) =>
        target === root
          ? Effect.succeed(root)
          : projects
              .getByWorkspaceRoot(target)
              .pipe(Effect.map((project) => (Option.isSome(project) ? target : root))),
      ),
      Effect.orElseSucceed(() => root),
    );
  const rootFromProbe = (probed: Result.Result<string, ScratchUnavailableError>) =>
    Result.isSuccess(probed)
      ? scratchProjectRoot(probed.success).pipe(Effect.asSome)
      : Effect.succeedNone;
  const scratchRoot = scratchProbe.pipe(Effect.flatMap(rootFromProbe));
  const settledScratchRoot = probe.pipe(
    // oxlint-disable-next-line t3code/no-unbounded-retry -- the scratch folder can appear at any time; backs off to a minute until the scope closes
    Effect.retry({ schedule: settledProbeRetry }),
    Effect.orElseSucceed(() =>
      Result.fail(new ScratchUnavailableError({ baseDir: config.baseDir })),
    ),
    Effect.onInterrupt(() => invalidate),
    Effect.flatMap(rootFromProbe),
  );

  const makeScratchFolder = (folder: string) =>
    fileSystem
      .makeDirectory(folder, { recursive: true })
      .pipe(Effect.mapError((cause) => new ScratchFolderError({ folder, cause })));

  const isMissing = (folder: string) =>
    fileSystem.stat(folder).pipe(
      Effect.as(false),
      Effect.catch((error) => Effect.succeed(error.reason._tag === "NotFound")),
    );

  // A rename can leave a symlink at the old name. A project already at the current folder or its
  // real path is the one scratchProjectRoot uses, so nothing may move onto it.
  const isOldNameOf = Effect.fnUntraced(function* (previousRoot: string, root: string) {
    const target = yield* fileSystem.realPath(root).pipe(Effect.option);
    const previousTarget = yield* fileSystem.realPath(previousRoot).pipe(Effect.option);
    if (Option.isNone(target) || !Option.contains(previousTarget, target.value)) return false;
    const current = yield* projectStore.list({ workspaceRoots: [root, target.value] });
    return current.length === 0;
  });

  /** False when a needed move did not happen and can be tried again. */
  const relocateIfMoved = Effect.fn("ManagedProjectFolders.relocateIfMoved")(
    function* (project: ProjectStore.ProjectRow, root: string) {
      const previousRoot = project.workspaceRoot;
      if (previousRoot === root || path.basename(previousRoot) !== path.basename(root)) return true;
      const receipt = yield* receipts.getProjectByCommandId(
        scratchProjectCommandId(project.projectId),
      );
      if (!Option.exists(receipt, ({ status }) => status === "accepted")) return true;
      const missing = yield* isMissing(previousRoot);
      if (!missing && !(yield* isOldNameOf(previousRoot, root))) return true;
      if (Result.isFailure(yield* scratchProbe)) return false;
      yield* makeScratchFolder(root);
      yield* projects.update({
        commandId: CommandId.make(`scratch-project-relocate:${yield* random.uuidV4()}`),
        projectId: project.projectId,
        workspaceRoot: root,
        ...(missing ? { expectedMissingWorkspaceRoot: previousRoot } : {}),
        moveThreadFolders: true,
      });
      return true;
    },
    // Another project already owns the new folder, so trying again cannot help.
    Effect.catchTags({ ProjectConflictError: () => Effect.succeed(true) }),
    Effect.catchCause((cause) =>
      Effect.logWarning("Failed to move the No project to the current data folder.", cause).pipe(
        Effect.as(false),
      ),
    ),
  );

  const [relocateOnce] = yield* Effect.cachedInvalidateWithTTL(
    projectStore.list().pipe(
      Effect.flatMap(
        Effect.forEach((project) =>
          relocateIfMoved(project, scratchFolderRoot(config.baseDir, path)),
        ),
      ),
      Effect.map((settled) => settled.every(Boolean)),
      Effect.catchCause((cause) =>
        Effect.logWarning("Failed to look for a moved No project.", cause).pipe(Effect.as(false)),
      ),
      // An interrupted caller must not leave its interruption cached for the others.
      Effect.uninterruptible,
      Effect.withSpan("ManagedProjectFolders.relocateScratchProject"),
    ),
    // A move that did not happen, remembered as done, would let a second No project in.
    Exit.match({
      onSuccess: (settled) => (settled ? Duration.infinity : Duration.zero),
      onFailure: () => Duration.zero,
    }),
  );
  const relocateScratchProject = Effect.asVoid(relocateOnce);

  const ensureScratchProject: ManagedProjectFolders["Service"]["ensureScratchProject"] = Effect.gen(
    function* () {
      const probedRoot = yield* scratchProbe.pipe(Effect.flatMap(Effect.fromResult));
      yield* makeScratchFolder(probedRoot);
      if (!(yield* relocateOnce)) {
        return yield* new ScratchProjectError({
          workspaceRoot: probedRoot,
          cause: "The existing No project could not be moved to this folder.",
        });
      }
      const workspaceRoot = yield* scratchProjectRoot(probedRoot);
      const id = yield* random
        .uuidV4()
        .pipe(Effect.mapError((cause) => new ScratchProjectError({ workspaceRoot, cause })));
      const bootstrapped = yield* projects
        .bootstrap({
          commandId: scratchProjectCommandId(id),
          projectId: ProjectId.make(id),
          title: "No project",
          workspaceRoot,
        })
        .pipe(
          // bootstrap reads before locking; racing creates return the winner in a conflict.
          Effect.catchTags({
            ProjectConflictError: (conflict) =>
              Effect.succeed({
                project: { id: conflict.conflictingProjectId },
                created: false,
              }),
          }),
          Effect.mapError((cause) => new ScratchProjectError({ workspaceRoot, cause })),
        );
      if (bootstrapped.created) {
        // Set once at create, so a user's own icon choice is never overwritten.
        yield* projects
          .update({
            commandId: CommandId.make(`scratch-project-icon:${id}`),
            projectId: bootstrapped.project.id,
            projectIcon: { kind: "lucide", name: "message-square-dashed", color: "gray" },
          })
          .pipe(Effect.mapError((cause) => new ScratchProjectError({ workspaceRoot, cause })));
      }
      return { projectId: bootstrapped.project.id };
    },
  );

  const isScratchRoot = (projectId: ProjectId, root: string) =>
    projects.getById(projectId).pipe(
      Effect.map(
        Option.exists((project) => path.resolve(project.workspaceRoot) === path.resolve(root)),
      ),
      Effect.orElseSucceed(() => false),
    );

  const isScratchProject: ManagedProjectFolders["Service"]["isScratchProject"] = (projectId) =>
    scratchRoot.pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.succeed(false),
          onSome: (root) => isScratchRoot(projectId, root),
        }),
      ),
    );

  const folderForThread: ManagedProjectFolders["Service"]["folderForThread"] = Effect.fn(
    "ManagedProjectFolders.folderForThread",
  )(function* (input) {
    const root = yield* scratchRoot;
    if (Option.isNone(root)) return Option.none();
    if (!(yield* isScratchRoot(input.projectId, root.value))) return Option.none();
    const date = DateTime.formatIso(yield* DateTime.now).slice(0, 10);
    const words = folderWords(input.text);
    const id = input.threadId.toLowerCase().replace(/[^a-z0-9]/g, "");
    const folderFor = (idPart: string) =>
      path.join(root.value, [date, words, idPart].filter(Boolean).join("-"));
    yield* makeScratchFolder(root.value);
    const fullFolder = folderFor(id);
    return yield* claimFreeFolder(
      (attempt) =>
        attempt === 1
          ? Effect.succeedSome(folderFor(id.slice(-8)))
          : attempt === 2
            ? Effect.succeedSome(fullFolder)
            : random.uuidV4().pipe(
                Effect.map((uuid) => Option.some(`${fullFolder}-${uuid.slice(0, 8)}`)),
                Effect.mapError((cause) => new ScratchFolderError({ folder: fullFolder, cause })),
              ),
      (folder, cause) => new ScratchFolderError({ folder, cause }),
    );
  });

  const namedProjectsRoot = path.resolve(config.baseDir, "projects");

  const resolveProjectParent = Effect.fn("ManagedProjectFolders.resolveProjectParent")(function* (
    parentPath: string | undefined,
    literalName: boolean,
  ) {
    const folderError = (folder: string) => (cause: PlatformError.PlatformError) =>
      new NamedProjectFolderError({ folder, cause });
    const cannotWrite = (folder: string) =>
      new ProjectCreateNewError({
        reason: "no-permission",
        folder,
        message: `Fox cannot write in ${folder}.`,
      });
    let parent: string;
    if (parentPath === undefined) {
      yield* fileSystem.makeDirectory(namedProjectsRoot).pipe(
        Effect.catchIf(
          (cause) => cause.reason._tag === "AlreadyExists",
          () => Effect.void,
        ),
        Effect.mapError(folderError(namedProjectsRoot)),
      );
      parent = yield* fileSystem
        .realPath(namedProjectsRoot)
        .pipe(Effect.mapError(folderError(namedProjectsRoot)));
    } else {
      const expanded = expandHomePath(parentPath, home);
      if (!path.isAbsolute(expanded))
        return yield* new ProjectCreateNewError({
          reason: "no-parent",
          folder: parentPath,
          message: "Choose a folder with a full path.",
        });
      parent = yield* fileSystem
        .realPath(path.resolve(expanded))
        .pipe(Effect.mapError(folderError(parentPath)));
    }
    const reportedParent = literalName ? parent : (parentPath ?? namedProjectsRoot);
    const info = yield* fileSystem.stat(parent).pipe(Effect.mapError(folderError(reportedParent)));
    if (info.type !== "Directory")
      return yield* new ProjectCreateNewError({
        reason: "no-parent",
        folder: reportedParent,
        message: "This path is not a folder.",
      });

    if (literalName) return parent;
    const base = yield* fileSystem.realPath(config.baseDir).pipe(Effect.option);
    const managed = Option.map(base, (root) => path.join(root, "projects"));
    const within = (root: string) =>
      !isFilesystemRoot(root, path) && isWithinRoot(path, parent, root);
    const withinExisting = (root: string) =>
      fileSystem.realPath(root).pipe(Effect.option, Effect.map(Option.exists(within)));
    if (Option.exists(managed, within) || (yield* withinExisting(home))) return parent;
    const configured = yield* settings.getSettings.pipe(
      Effect.map((current) => current.addProjectBaseDirectory),
      Effect.orElseSucceed(() => ""),
    );
    const configuredBase = expandHomePath(configured, home);
    if (path.isAbsolute(configuredBase) && (yield* withinExisting(configuredBase))) return parent;
    const registered = yield* projectStore.listShells().pipe(Effect.orElseSucceed(() => []));
    for (const project of registered) {
      if (yield* withinExisting(project.workspaceRoot)) return parent;
    }
    return yield* cannotWrite(reportedParent);
  });

  const claimNamedFolder = Effect.fn("ManagedProjectFolders.claimNamedFolder")(function* (
    name: string,
    parentPath: string | undefined,
    exactName: boolean,
    literalName: boolean,
  ) {
    const parent =
      literalName || parentPath !== undefined
        ? yield* resolveProjectParent(parentPath, literalName)
        : namedProjectsRoot;
    if (!literalName && parentPath === undefined) {
      yield* fileSystem
        .makeDirectory(parent, { recursive: true })
        .pipe(Effect.mapError((cause) => new NamedProjectFolderError({ folder: parent, cause })));
    }
    const folderName = literalName ? name : newProjectFolderName(name);
    const attempts =
      literalName || (exactName && /[a-z0-9]/i.test(foldLatinDiacritics(name)))
        ? 1
        : MAX_NAMED_FOLDER_ATTEMPTS;
    const claimed = yield* claimFreeFolder(
      (attempt) =>
        Effect.succeed(
          attempt > attempts
            ? Option.none()
            : Option.some(
                path.join(parent, attempt === 1 ? folderName : `${folderName}-${attempt}`),
              ),
        ),
      (folder, cause) => new NamedProjectFolderError({ folder, cause }),
      // A project whose folder was removed from disk still owns its path. Checked after the claim
      // because getByWorkspaceRoot fails on a missing folder.
      (folder) =>
        projects.getByWorkspaceRoot(folder).pipe(
          Effect.map(Option.isSome),
          Effect.mapError((cause) => new NamedProjectFolderError({ folder, cause })),
        ),
    );
    if (Option.isSome(claimed)) return claimed.value;
    if (attempts === 1)
      return yield* new ProjectCreateNewError({
        reason: "name-taken",
        message: `There is already a folder named ${folderName} here.`,
      });
    return yield* new NamedProjectFolderError({
      folder: path.join(parent, folderName),
      cause: `Every folder name for "${folderName}" is taken.`,
    });
  });

  const scaffoldRepository = Effect.fn("ManagedProjectFolders.scaffoldRepository")(function* (
    cwd: string,
    name: string,
  ) {
    const branch =
      (yield* git
        .readConfigValue(cwd, "init.defaultBranch")
        .pipe(Effect.orElseSucceed(() => null))) ?? "main";
    yield* git.execute({
      operation: "ManagedProjectFolders.init",
      cwd,
      args: ["init", `--initial-branch=${branch}`],
      timeoutMs: 10_000,
    });
    yield* fileSystem.writeFileString(path.join(cwd, "README.md"), namedProjectReadme(name));
    yield* fileSystem.makeDirectory(path.join(cwd, "assets"));
    yield* fileSystem.writeFileString(
      path.join(cwd, "assets", "icon.svg"),
      namedProjectIconSvg(name),
    );
    // Force explicit filenames so global ignore rules cannot drop them, and keep
    // core.safecrlf=true from refusing the LF files under CRLF conversion.
    yield* git.execute({
      operation: "ManagedProjectFolders.add",
      cwd,
      args: ["-c", "core.safecrlf=false", "add", "--force", "--", "README.md", "assets/icon.svg"],
      timeoutMs: 10_000,
    });
    const commit = (config: ReadonlyArray<string>) =>
      git.execute({
        operation: "ManagedProjectFolders.commit",
        cwd,
        args: [...config, "commit", "--message", "Initial commit"],
        env: { LANGUAGE: "C" },
        allowNonZeroExit: true,
        timeoutMs: 30_000,
      });
    const commitError = yield* commit([]).pipe(
      // Fox wrote these files, so Fox signs them while the person has no name in Git.
      Effect.filterOrElse(
        ({ exitCode, stderr }) => exitCode === 0 || !GIT_HAS_NO_NAME.test(stderr),
        () => commit(["-c", "user.name=Fox", "-c", "user.email=fox@localhost"]),
      ),
      Effect.map((result) =>
        result.exitCode === 0 ? undefined : describeCommitFailure(result.stderr),
      ),
      Effect.catch((error) => Effect.succeed(error.message)),
    );
    if (commitError !== undefined)
      yield* Effect.logWarning("A new project has no first commit.", { cwd, commitError });
    return commitError;
  });

  const makeNamedProject: ManagedProjectFolders["Service"]["createNamedProject"] = Effect.fn(
    "ManagedProjectFolders.createNamedProject",
  )(function* (input) {
    const literalName = input.initializeGit !== undefined;
    if (
      literalName &&
      (/[<>:"|?*\\/\p{Cc}]/u.test(input.name) ||
        !/[\p{L}\p{N}]/u.test(input.name) ||
        input.name.trim() !== input.name ||
        input.name.endsWith(".") ||
        input.name.toLowerCase() === ".git" ||
        Buffer.byteLength(input.name) > 255)
    )
      return yield* new ProjectCreateNewError({
        reason: "bad-name",
        message: "Choose a different folder name.",
      });
    if (input.exactName && (/[\\/\p{Cc}]/u.test(input.name) || !/[\p{L}\p{N}]/u.test(input.name)))
      return yield* new ProjectCreateNewError({
        reason: "bad-name",
        message: "A name needs a letter or a number, and no slash.",
      });
    const workspaceRoot = yield* claimNamedFolder(
      input.name,
      input.parentPath,
      input.exactName === true,
      literalName,
    );
    const removeFolder = fileSystem
      .remove(workspaceRoot, { recursive: true })
      .pipe(Effect.ignoreCause);
    const prepareFolder =
      input.initializeGit === false
        ? Effect.undefined
        : scaffoldRepository(workspaceRoot, input.name);
    const prepared = yield* Effect.all([
      prepareFolder.pipe(
        Effect.mapError((cause) => new NamedProjectFolderError({ folder: workspaceRoot, cause })),
      ),
      random
        .uuidV4()
        .pipe(Effect.mapError((cause) => new NamedProjectCreateError({ workspaceRoot, cause }))),
    ]).pipe(Effect.onError(() => removeFolder));
    const [commitError, id] = prepared;
    const project = yield* projects
      .create({
        commandId: CommandId.make(`named-project:${id}`),
        projectId: ProjectId.make(id),
        title: input.name,
        workspaceRoot,
        ...(input.scripts === undefined ? {} : { scripts: input.scripts }),
      })
      .pipe(
        // Re-check ownership (deleted projects included) before removing the folder; interruption after commit can leave an owner.
        Effect.onExit((exit) =>
          Exit.isSuccess(exit) ||
          Option.exists(
            Cause.findErrorOption(exit.cause),
            (error) => error._tag === "ProjectConflictError",
          )
            ? Effect.void
            : projects.getByWorkspaceRoot(workspaceRoot, { includeDeleted: true }).pipe(
                Effect.flatMap((owner) => (Option.isNone(owner) ? removeFolder : Effect.void)),
                Effect.ignoreCause,
              ),
        ),
        Effect.mapError((cause) => new NamedProjectCreateError({ workspaceRoot, cause })),
      );
    return {
      projectId: project.id,
      workspaceRoot,
      ...(commitError === undefined ? {} : { commitError }),
    };
  });

  const createNamedProject: ManagedProjectFolders["Service"]["createNamedProject"] = (input) =>
    input.exactName || input.parentPath !== undefined || input.initializeGit !== undefined
      ? makeNamedProject(input).pipe(
          Effect.mapError((error) =>
            error._tag === "ProjectCreateNewError"
              ? error
              : describeNamedProjectFailure(error, input.initializeGit !== undefined),
          ),
        )
      : makeNamedProject(input);

  return ManagedProjectFolders.of({
    scratchRoot,
    settledScratchRoot,
    relocateScratchProject,
    ensureScratchProject,
    isScratchProject,
    folderForThread,
    namedProjectsRoot,
    createNamedProject,
  });
});

export const layer = Layer.effect(ManagedProjectFolders, make).pipe(
  Layer.provide(Layer.merge(ProjectStore.layer, CommandReceiptStore.layer)),
);
