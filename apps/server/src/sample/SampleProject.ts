import { CommandId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  ProviderDriverKind,
  type ProviderInstanceConfig,
} from "@t3tools/contracts/providerInstance";
import {
  EXAMPLE_AGENT_INSTANCE_ID,
  ExampleWords,
  SampleProject as Sample,
  type SampleProjectCreateInput,
  SampleProjectError,
  type SampleProjectRemoveResult,
  type SampleProjectStatus,
} from "@t3tools/contracts/sampleProject";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSelfInvocation, selfInvocationArgs } from "@t3tools/shared/nodeRuntime";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import { expandHomePath } from "../os-jank.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { SAMPLE_FILES, SAMPLE_OPEN_CHANGE, TOTALS_FILE } from "./sampleFiles.ts";

const FOLDER_NAME = "fox-sample";
const MAX_FOLDER_ATTEMPTS = 100;

/** What Fox made, so that removing the sample takes away exactly that. */
const Made = Schema.Struct({
  ...Sample.fields,
  files: Schema.Array(Schema.String),
  madeParent: Schema.Boolean,
  exampleWords: Schema.optionalKey(ExampleWords),
});
const MadeJson = Schema.fromJsonString(Made);
const decodeMade = Schema.decodeEffect(MadeJson);
const encodeMade = Schema.encodeEffect(MadeJson);
const isSampleError = Schema.is(SampleProjectError);

export class SampleProject extends Context.Service<
  SampleProject,
  {
    readonly status: Effect.Effect<SampleProjectStatus, SampleProjectError>;
    /** Makes the sample, or gives back the one that exists. */
    readonly create: (input: SampleProjectCreateInput) => Effect.Effect<Sample, SampleProjectError>;
    readonly remove: Effect.Effect<SampleProjectRemoveResult, SampleProjectError>;
  }
>()("t3/sample/SampleProject") {}

const reasonOf = (cause: unknown): SampleProjectError["reason"] => {
  if (!PlatformError.isPlatformError(cause)) return "failed";
  if (cause.reason._tag === "NotFound") return "no-parent";
  return cause.reason._tag === "PermissionDenied" ||
    /EACCES|EPERM|EROFS/.test(String(cause.reason.cause ?? ""))
    ? "no-permission"
    : "failed";
};

const failedIn = (folder: string) =>
  Effect.mapError((cause: unknown) =>
    isSampleError(cause) ? cause : new SampleProjectError({ reason: reasonOf(cause), folder }),
  );

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const projects = yield* ProjectService.ProjectService;
  const settings = yield* ServerSettings.ServerSettingsService;
  const random = yield* SecureRandom.SecureRandom;
  const self = yield* resolveSelfInvocation();
  const one = yield* Semaphore.make(1);

  const madePath = path.join(config.stateDir, "sample-project.json");
  const defaultParent = path.join(yield* HostProcess.HomeDirectory, "projects");

  const readMade = fileSystem
    .readFileString(madePath)
    .pipe(Effect.flatMap(decodeMade), Effect.option);
  const saveMade = (made: typeof Made.Type) =>
    encodeMade(made).pipe(Effect.flatMap((text) => fileSystem.writeFileString(madePath, text)));

  const exampleAgent = (words: ExampleWords | undefined): ProviderInstanceConfig => ({
    driver: ProviderDriverKind.make("acpRegistry"),
    displayName: "Example",
    enabled: false,
    environment: [{ name: "ELECTRON_RUN_AS_NODE", value: "1", sensitive: false }],
    config: {
      source: "local",
      commandPath: self.command,
      commandArgs: selfInvocationArgs(self, [
        "__example-agent",
        ...(words === undefined ? [] : [JSON.stringify(words)]),
      ]),
    },
  });
  const addExampleAgent = Effect.fn("SampleProject.addExampleAgent")(function* ({
    projectId,
    exampleWords,
  }: typeof Made.Type) {
    yield* settings.updateProviderInstance({
      operation: "upsert",
      instanceId: EXAMPLE_AGENT_INSTANCE_ID,
      instance: exampleAgent(exampleWords),
    });
    yield* settings.updateProjectSettingsOverrides(projectId, (current) => ({
      ...current,
      providerInstances: {
        ...current?.providerInstances,
        [EXAMPLE_AGENT_INSTANCE_ID]: { enabled: true },
      },
    }));
  });
  const hasExampleAgent = settings.getSettings.pipe(
    Effect.map(({ providerInstances }) =>
      Object.hasOwn(providerInstances, EXAMPLE_AGENT_INSTANCE_ID),
    ),
  );

  const claimFolder = Effect.fn("SampleProject.claimFolder")(function* (parent: string) {
    for (let attempt = 1; attempt <= MAX_FOLDER_ATTEMPTS; attempt++) {
      const folder = path.join(parent, attempt === 1 ? FOLDER_NAME : `${FOLDER_NAME}-${attempt}`);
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
  const commitFiles = Effect.fn("SampleProject.commitFiles")(function* (cwd: string) {
    const run = (args: ReadonlyArray<string>) =>
      git.execute({ operation: "SampleProject.git", cwd, args, timeoutMs: 30_000 });
    yield* run(["init", "--initial-branch=main"]);
    yield* run(["-c", "core.safecrlf=false", "add", "--force", "--", ...Object.keys(SAMPLE_FILES)]);
    yield* run([
      "-c",
      "user.name=Fox",
      "-c",
      "user.email=fox@localhost",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--no-verify",
      "--message",
      "Invoices page",
    ]);
  });

  const fillFolder = Effect.fn("SampleProject.fillFolder")(function* (folder: string) {
    yield* Effect.forEach(Object.entries(SAMPLE_FILES), ([file, text]) =>
      writeFile(folder, file, text),
    );
    const hasGit = yield* commitFiles(folder).pipe(
      Effect.as(true),
      Effect.catch((error) =>
        Effect.logInfo("The sample project has no Git history.", error).pipe(
          Effect.andThen(
            fileSystem.remove(path.join(folder, ".git"), { recursive: true, force: true }),
          ),
          Effect.as(false),
        ),
      ),
    );
    yield* writeFile(folder, SAMPLE_OPEN_CHANGE.file, SAMPLE_OPEN_CHANGE.text);
    return hasGit;
  });

  const addProject = Effect.fn("SampleProject.addProject")(function* (workspaceRoot: string) {
    const existing = yield* projects.getByWorkspaceRoot(workspaceRoot);
    if (Option.isSome(existing)) return existing.value.id;
    const id = yield* random.uuidV4();
    const project = yield* projects.create({
      commandId: CommandId.make(`sample-project:${id}`),
      projectId: ProjectId.make(id),
      title: FOLDER_NAME,
      workspaceRoot,
    });
    return project.id;
  });

  const sampleOf = ({ projectId, workspaceRoot, hasGit }: typeof Made.Type): Sample => ({
    projectId,
    workspaceRoot,
    hasGit,
  });

  const status: SampleProject["Service"]["status"] = Effect.gen(function* () {
    const made = yield* readMade;
    if (Option.isNone(made)) return { sample: null, parentPath: defaultParent };
    const parentPath = path.dirname(made.value.workspaceRoot);
    const project = yield* projects.getById(made.value.projectId);
    const isThere = yield* fileSystem.exists(made.value.workspaceRoot);
    if (Option.isNone(project) || !isThere) return { sample: null, parentPath };
    // An update of Fox can move the program that plays the example.
    if (yield* hasExampleAgent) yield* addExampleAgent(made.value);
    return { sample: sampleOf(made.value), parentPath };
  }).pipe(failedIn(defaultParent), one.withPermits(1), Effect.withSpan("SampleProject.status"));

  const makeNew = Effect.fn("SampleProject.makeNew")(function* (parentPath: string | undefined) {
    const parent =
      parentPath === undefined
        ? defaultParent
        : path.resolve(
            yield* expandHomePath(parentPath).pipe(Effect.provideService(Path.Path, path)),
          );
    const madeParent = parentPath === undefined && !(yield* fileSystem.exists(parent));
    if (madeParent) yield* fileSystem.makeDirectory(parent, { recursive: true });
    const workspaceRoot = yield* claimFolder(parent);
    return yield* Effect.gen(function* () {
      const hasGit = yield* fillFolder(workspaceRoot);
      const projectId = yield* addProject(workspaceRoot);
      const files = Object.keys(SAMPLE_FILES);
      return { projectId, workspaceRoot, hasGit, files, madeParent };
    }).pipe(
      Effect.onError(() =>
        fileSystem.remove(workspaceRoot, { recursive: true }).pipe(Effect.ignoreCause),
      ),
    );
  });

  const createOne = Effect.fn("SampleProject.create")(
    function* (input: SampleProjectCreateInput) {
      const before = yield* readMade;
      const isThere =
        Option.isSome(before) && (yield* fileSystem.exists(before.value.workspaceRoot));
      const found =
        Option.isSome(before) && isThere
          ? { ...before.value, projectId: yield* addProject(before.value.workspaceRoot) }
          : yield* makeNew(input.parentPath);
      const made = {
        ...found,
        ...(input.exampleWords === undefined ? {} : { exampleWords: input.exampleWords }),
      };
      yield* saveMade(made);
      if (isThere && input.putErrorBack) {
        yield* writeFile(made.workspaceRoot, TOTALS_FILE, SAMPLE_FILES[TOTALS_FILE]!);
      }
      if (input.withExample) yield* addExampleAgent(made);
      return sampleOf(made);
    },
    (effect, input) => effect.pipe(failedIn(input.parentPath ?? defaultParent), one.withPermits(1)),
  );

  /** Removes a folder that has nothing in it, and says whether it is gone. */
  const removeEmpty = Effect.fnUntraced(function* (folder: string) {
    const entries = yield* fileSystem.readDirectory(folder).pipe(Effect.option);
    if (Option.isNone(entries)) return true;
    if (entries.value.length > 0) return false;
    yield* fileSystem.remove(folder, { recursive: true });
    return true;
  });

  const removeFiles = Effect.fn("SampleProject.removeFiles")(function* (made: typeof Made.Type) {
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

  const remove: SampleProject["Service"]["remove"] = Effect.gen(function* () {
    const made = yield* readMade;
    if (Option.isNone(made)) return { projectId: null, keptFolder: null };
    const { projectId } = made.value;
    if (Option.isSome(yield* projects.getById(projectId))) {
      yield* projects.delete({
        commandId: CommandId.make(`sample-project-remove:${yield* random.uuidV4()}`),
        projectId,
        force: true,
      });
    }
    if (yield* hasExampleAgent) {
      yield* settings.updateProjectSettingsOverrides(projectId, () => ({}));
      yield* settings.updateProviderInstance({
        operation: "remove",
        instanceId: EXAMPLE_AGENT_INSTANCE_ID,
      });
    }
    const keptFolder = yield* removeFiles(made.value);
    yield* fileSystem.remove(madePath, { force: true });
    return { projectId: made.value.projectId, keptFolder };
  }).pipe(failedIn(FOLDER_NAME), one.withPermits(1), Effect.withSpan("SampleProject.remove"));

  return SampleProject.of({ status, create: createOne, remove });
});

export const layer = Layer.effect(SampleProject, make);
