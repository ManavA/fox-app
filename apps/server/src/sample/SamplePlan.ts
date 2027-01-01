import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { PlanBody } from "@t3tools/contracts/commander";
import {
  EXAMPLE_AGENT_INSTANCE_ID,
  PLAN_RUN,
  type SamplePlanInput,
  SamplePlanMade,
  SampleProjectError,
} from "@t3tools/contracts/sampleProject";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as Commander from "../commander/Commander.ts";
import * as PlanStore from "../commander/PlanStore.ts";
import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import { makeSampleFolders } from "./sampleFolders.ts";
import {
  changeMessage,
  GIT_CHECK,
  NODE_CHECK,
  PRICES_FILE,
  PRICES_FILES,
  pricesAfter,
  SHOP_FILES,
} from "./samplePlanFiles.ts";
import * as SampleProject from "./SampleProject.ts";

const LIBRARY = "fox-sample-prices";
const SHOP = "fox-sample-shop";

const MadeProject = Schema.Struct({
  projectId: ProjectId,
  workspaceRoot: Schema.String,
  files: Schema.Array(Schema.String),
});
const Made = Schema.Struct({
  planId: Schema.String,
  library: MadeProject,
  shop: MadeProject,
  /** How many changes the prices had. */
  changes: Schema.Int,
});
const MadeJson = Schema.fromJsonString(Made);
const decodeMade = Schema.decodeEffect(MadeJson);
const encodeMade = Schema.encodeEffect(MadeJson);

export class SamplePlan extends Context.Service<
  SamplePlan,
  {
    /** Makes two small projects with a plan between them, or gives back the ones that exist. */
    readonly make: (input: SamplePlanInput) => Effect.Effect<SamplePlanMade, SampleProjectError>;
    readonly remove: Effect.Effect<void, SampleProjectError>;
  }
>()("t3/sample/SamplePlan") {}

const failed = Effect.mapError(
  (cause: unknown) =>
    new SampleProjectError({
      reason: "failed",
      folder: LIBRARY,
      ...(cause instanceof Error ? { detail: cause.message } : {}),
    }),
);

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const commander = yield* Commander.Commander;
  const store = yield* PlanStore.PlanStore;
  const samples = yield* SampleProject.SampleProject;
  const settings = yield* ServerSettings.ServerSettingsService;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const processes = yield* ProcessRunner.ProcessRunner;
  const folders = yield* makeSampleFolders;
  const one = yield* Semaphore.make(1);
  const madePath = path.join(config.stateDir, "sample-plan.json");

  const readMade = fileSystem
    .readFileString(madePath)
    .pipe(Effect.flatMap(decodeMade), Effect.option);
  const saveMade = (made: typeof Made.Type) =>
    encodeMade(made).pipe(Effect.flatMap((text) => fileSystem.writeFileString(madePath, text)));

  const removeProject = Effect.fnUntraced(function* (made: typeof MadeProject.Type) {
    yield* folders.removeCopies(made.workspaceRoot);
    yield* folders.deleteProject(made.projectId);
    yield* settings.updateProjectSettingsOverrides(made.projectId, () => ({}));
    yield* folders.removeFiles({ ...made, hasGit: true, madeParent: false });
  });

  const makeProject = Effect.fnUntraced(function* (
    parent: string,
    name: string,
    files: Readonly<Record<string, string>>,
  ) {
    const workspaceRoot = yield* folders.claimFolder(parent, name);
    return yield* Effect.gen(function* () {
      yield* Effect.forEach(Object.entries(files), ([file, text]) =>
        folders.writeFile(workspaceRoot, file, text),
      );
      yield* folders.begin(workspaceRoot);
      yield* folders.commit(workspaceRoot, Object.keys(files), name);
      const projectId = yield* folders.addProject(workspaceRoot, name);
      return { projectId, workspaceRoot, files: Object.keys(files) };
    }).pipe(
      Effect.onError(() =>
        fileSystem.remove(workspaceRoot, { recursive: true }).pipe(Effect.ignoreCause),
      ),
    );
  });

  const changePrices = Effect.fnUntraced(function* (library: string, change: number) {
    yield* folders.writeFile(library, PRICES_FILE, pricesAfter(change));
    yield* folders.commit(library, [PRICES_FILE], changeMessage(change));
  });

  const hasNode = processes
    .run({ command: "node", args: ["--version"], timeout: "10 seconds" })
    .pipe(
      Effect.map(({ code }) => code === 0),
      Effect.orElseSucceed(() => false),
    );

  const awaitExample = Effect.gen(function* () {
    for (let tries = 0; tries < 80; tries++) {
      const known = yield* providers.getProviders;
      if (
        known.some(
          ({ instanceId, enabled, installed, models }) =>
            instanceId === EXAMPLE_AGENT_INSTANCE_ID &&
            enabled &&
            installed &&
            models.some(({ slug }) => slug === PLAN_RUN),
        )
      ) {
        return;
      }
      yield* Effect.sleep("250 millis");
    }
  });

  const draft = Effect.fnUntraced(function* (
    input: SamplePlanInput,
    library: ProjectId,
    shop: ProjectId,
  ) {
    const body: PlanBody = {
      title: input.title,
      when: { project: library, branch: "main", commits: "local" },
      task: input.task,
      apps: [{ project: shop, name: SHOP, checks: [(yield* hasNode) ? NODE_CHECK : GIT_CHECK] }],
      agent: { instanceId: EXAMPLE_AGENT_INSTANCE_ID, model: PLAN_RUN },
      mode: "auto-accept-edits",
      limits: { atOnce: 1, minutes: 5, runsPerDay: 24 },
    };
    return (yield* commander.draft({ threadId: null, body })).planId;
  });

  const isWhole = Effect.fnUntraced(function* (made: typeof Made.Type) {
    for (const { projectId, workspaceRoot } of [made.library, made.shop]) {
      if (!(yield* folders.hasProject(projectId, workspaceRoot))) return false;
    }
    return true;
  });

  const removeMade = Effect.fnUntraced(function* (made: typeof Made.Type) {
    yield* commander.turnOff(made.planId).pipe(Effect.catchTags({ PlanError: () => Effect.void }));
    yield* store.remove(made.planId);
    yield* removeProject(made.shop);
    yield* removeProject(made.library);
    yield* fileSystem.remove(madePath, { force: true });
  });

  const makeNew = Effect.fnUntraced(function* (input: SamplePlanInput, parent: string) {
    const library = yield* makeProject(parent, LIBRARY, PRICES_FILES);
    const shop = yield* makeProject(parent, SHOP, SHOP_FILES).pipe(
      Effect.onError(() => removeProject(library).pipe(Effect.ignoreCause)),
    );
    yield* changePrices(library.workspaceRoot, 1);
    yield* settings.updateProjectSettingsOverrides(shop.projectId, (current) => ({
      ...current,
      providerInstances: {
        ...current?.providerInstances,
        [EXAMPLE_AGENT_INSTANCE_ID]: { enabled: true },
      },
    }));
    yield* awaitExample;
    const planId = yield* draft(input, library.projectId, shop.projectId);
    return { planId, library, shop, changes: 1 };
  });

  const makeOne = Effect.fn("SamplePlan.make")(
    function* (input: SamplePlanInput) {
      const sample = yield* samples.create({
        withExample: true,
        ...(input.exampleWords === undefined ? {} : { exampleWords: input.exampleWords }),
      });
      const before = yield* readMade;
      let made = Option.getOrNull(before);
      if (made !== null && !(yield* isWhole(made))) {
        yield* removeMade(made);
        made = null;
      }
      if (made === null) {
        made = yield* makeNew(input, path.dirname(sample.workspaceRoot));
      } else {
        const { planId } = made;
        if (!(yield* commander.list).some((plan) => plan.planId === planId)) {
          yield* awaitExample;
          made = {
            ...made,
            planId: yield* draft(input, made.library.projectId, made.shop.projectId),
          };
        }
      }
      if (input.change) {
        made = { ...made, changes: made.changes + 1 };
        yield* changePrices(made.library.workspaceRoot, made.changes);
      }
      yield* saveMade(made);
      if (input.change) yield* commander.lookAtAll();
      return { planId: made.planId };
    },
    (effect) => effect.pipe(failed, one.withPermits(1)),
  );

  const remove: SamplePlan["Service"]["remove"] = readMade.pipe(
    Effect.flatMap(Option.match({ onNone: () => Effect.void, onSome: removeMade })),
    failed,
    one.withPermits(1),
    Effect.withSpan("SamplePlan.remove"),
  );

  return SamplePlan.of({ make: makeOne, remove });
});

export const layer = Layer.effect(SamplePlan, make);
