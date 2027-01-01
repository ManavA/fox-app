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
import { makeSampleFolders } from "./sampleFolders.ts";
import { SAMPLE_FILES, SAMPLE_OPEN_CHANGE, TOTALS_FILE } from "./sampleFiles.ts";

const FOLDER_NAME = "fox-sample";
/** What Fox made for the sample plan. SamplePlan.ts writes it. */
export const PLAN_RECORD = "sample-plan.json";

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
  const projects = yield* ProjectService.ProjectService;
  const settings = yield* ServerSettings.ServerSettingsService;
  const self = yield* resolveSelfInvocation();
  const one = yield* Semaphore.make(1);
  const folders = yield* makeSampleFolders;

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

  const fillFolder = Effect.fn("SampleProject.fillFolder")(function* (folder: string) {
    yield* Effect.forEach(Object.entries(SAMPLE_FILES), ([file, text]) =>
      folders.writeFile(folder, file, text),
    );
    const hasGit = yield* folders.begin(folder).pipe(
      Effect.andThen(folders.commit(folder, Object.keys(SAMPLE_FILES), "Invoices page")),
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
    yield* folders.writeFile(folder, SAMPLE_OPEN_CHANGE.file, SAMPLE_OPEN_CHANGE.text);
    return hasGit;
  });

  const sampleOf = Effect.fnUntraced(function* ({
    projectId,
    workspaceRoot,
    hasGit,
  }: typeof Made.Type) {
    const totals = yield* fileSystem
      .readFileString(path.join(workspaceRoot, TOTALS_FILE))
      .pipe(Effect.orElseSucceed(() => ""));
    return { projectId, workspaceRoot, hasGit, isFixed: totals !== SAMPLE_FILES[TOTALS_FILE] };
  });

  const status: SampleProject["Service"]["status"] = Effect.gen(function* () {
    const made = yield* readMade;
    const hasPlan = yield* fileSystem.exists(path.join(config.stateDir, PLAN_RECORD));
    if (Option.isNone(made)) return { sample: null, parentPath: defaultParent, hasPlan };
    const parentPath = path.dirname(made.value.workspaceRoot);
    const project = yield* projects.getById(made.value.projectId);
    const isThere = yield* fileSystem.exists(made.value.workspaceRoot);
    if (Option.isNone(project) || !isThere) return { sample: null, parentPath, hasPlan };
    // An update of Fox can move the program that plays the example.
    if (yield* hasExampleAgent) yield* addExampleAgent(made.value);
    return { sample: yield* sampleOf(made.value), parentPath, hasPlan };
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
    const workspaceRoot = yield* folders.claimFolder(parent, FOLDER_NAME);
    return yield* Effect.gen(function* () {
      const hasGit = yield* fillFolder(workspaceRoot);
      const projectId = yield* folders.addProject(workspaceRoot, FOLDER_NAME);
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
          ? {
              ...before.value,
              projectId: yield* folders.addProject(before.value.workspaceRoot, FOLDER_NAME),
            }
          : yield* makeNew(input.parentPath);
      const made = {
        ...found,
        ...(input.exampleWords === undefined ? {} : { exampleWords: input.exampleWords }),
      };
      yield* saveMade(made);
      if (isThere && input.putErrorBack) {
        yield* folders.writeFile(made.workspaceRoot, TOTALS_FILE, SAMPLE_FILES[TOTALS_FILE]!);
      }
      if (input.withExample) yield* addExampleAgent(made);
      return yield* sampleOf(made);
    },
    (effect, input) => effect.pipe(failedIn(input.parentPath ?? defaultParent), one.withPermits(1)),
  );

  const remove: SampleProject["Service"]["remove"] = Effect.gen(function* () {
    const made = yield* readMade;
    if (Option.isNone(made)) return { projectId: null, keptFolder: null, keptFolders: [] };
    const { projectId } = made.value;
    yield* folders.deleteProject(projectId);
    if (yield* hasExampleAgent) {
      yield* settings.updateProjectSettingsOverrides(projectId, () => ({}));
      yield* settings.updateProviderInstance({
        operation: "remove",
        instanceId: EXAMPLE_AGENT_INSTANCE_ID,
      });
    }
    const keptFolders = yield* folders.removeFiles(made.value);
    yield* fileSystem.remove(madePath, { force: true });
    return { projectId, keptFolder: keptFolders[0] ?? null, keptFolders };
  }).pipe(failedIn(FOLDER_NAME), one.withPermits(1), Effect.withSpan("SampleProject.remove"));

  return SampleProject.of({ status, create: createOne, remove });
});

export const layer = Layer.effect(SampleProject, make);
