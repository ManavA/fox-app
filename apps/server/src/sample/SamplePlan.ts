import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { isWorkflowPlan, type PlanBody } from "@t3tools/contracts/commander";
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
import * as Scope from "effect/Scope";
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
const PARTS = {
  library: { name: LIBRARY, files: PRICES_FILES },
  shop: { name: SHOP, files: SHOP_FILES },
} as const;

/** Written down before each thing is made, so that a stop in between loses nothing. */
const MadeProject = Schema.Struct({
  projectId: Schema.NullOr(ProjectId),
  workspaceRoot: Schema.String,
});
const Made = Schema.Struct({
  planId: Schema.NullOr(Schema.String),
  library: Schema.NullOr(MadeProject),
  shop: Schema.NullOr(MadeProject),
  /** How many changes the prices had. */
  changes: Schema.Int,
});
type Made = typeof Made.Type;
const MadeJson = Schema.fromJsonString(Made);
const decodeMade = Schema.decodeEffect(MadeJson);
const encodeMade = Schema.encodeEffect(MadeJson);

export class SamplePlan extends Context.Service<
  SamplePlan,
  {
    /** Makes two small projects with a plan between them, or only what is missing of them. */
    readonly make: (input: SamplePlanInput) => Effect.Effect<SamplePlanMade, SampleProjectError>;
    /** Gives back the folders that stay, because they have work in them. */
    readonly remove: Effect.Effect<ReadonlyArray<string>, SampleProjectError>;
  }
>()("t3/sample/SamplePlan") {}

const isSampleError = Schema.is(SampleProjectError);
const failed = Effect.mapError((cause: unknown) =>
  isSampleError(cause)
    ? cause
    : new SampleProjectError({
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
  const scope = yield* Scope.Scope;
  const one = yield* Semaphore.make(1);
  const madePath = path.join(config.stateDir, SampleProject.PLAN_RECORD);

  const readMade = fileSystem
    .readFileString(madePath)
    .pipe(Effect.flatMap(decodeMade), Effect.option);
  const saveMade = (made: Made) =>
    encodeMade(made).pipe(Effect.flatMap((text) => fileSystem.writeFileString(madePath, text)));

  const makeProject = Effect.fnUntraced(function* (
    made: Made,
    part: "library" | "shop",
    parent: string,
  ) {
    const { name, files } = PARTS[part];
    let now = made;
    let workspaceRoot = made[part]?.workspaceRoot;
    if (workspaceRoot === undefined) {
      workspaceRoot = yield* folders.claimFolder(parent, name);
      now = { ...now, [part]: { projectId: null, workspaceRoot } };
      yield* saveMade(now);
    }
    if (!(yield* folders.hasCommit(workspaceRoot))) {
      if (part === "library") {
        now = { ...now, changes: Math.max(1, now.changes) };
        yield* saveMade(now);
      }
      for (const [file, text] of Object.entries(files)) {
        if (!(yield* fileSystem.exists(path.join(workspaceRoot, file)))) {
          yield* folders.writeFile(workspaceRoot, file, text);
        }
      }
      yield* folders.begin(workspaceRoot);
      yield* folders.commit(workspaceRoot, Object.keys(files), name);
      if (part === "library") {
        yield* changePrices(workspaceRoot, now.changes);
      }
    }
    const known = now[part]?.projectId ?? null;
    const projectId =
      known !== null && (yield* folders.hasProject(known))
        ? known
        : yield* folders.addProject(workspaceRoot, name);
    now = { ...now, [part]: { projectId, workspaceRoot } };
    yield* saveMade(now);
    return { made: now, projectId, workspaceRoot };
  });

  const changePrices = Effect.fnUntraced(function* (library: string, change: number) {
    if (!(yield* folders.isUntouched(library, PRICES_FILE))) {
      return yield* new SampleProjectError({ reason: "prices-in-use", folder: library });
    }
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
    planId: string | undefined,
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
    return (yield* commander.draft({ planId, threadId: null, body })).planId;
  });

  const makeOne = Effect.fn("SamplePlan.make")(
    function* (input: SamplePlanInput) {
      const sample = yield* samples.create({
        withExample: true,
        ...(input.exampleWords === undefined ? {} : { exampleWords: input.exampleWords }),
      });
      const before = Option.getOrElse(yield* readMade, (): Made => ({
        planId: null,
        library: null,
        shop: null,
        changes: 0,
      }));
      const parent = path.dirname(sample.workspaceRoot);
      const library = yield* makeProject(before, "library", parent);
      const shop = yield* makeProject(library.made, "shop", parent);
      let { made } = shop;
      yield* settings.updateProjectSettingsOverrides(shop.projectId, (current) => ({
        ...current,
        providerInstances: {
          ...current?.providerInstances,
          [EXAMPLE_AGENT_INSTANCE_ID]: { enabled: true },
        },
      }));
      const plan = (yield* commander.list).find(({ planId }) => planId === made.planId);
      let planId = plan?.planId;
      if (
        plan === undefined ||
        isWorkflowPlan(plan.body) ||
        plan.body.when.project !== library.projectId ||
        !plan.body.apps.some(({ project }) => project === shop.projectId)
      ) {
        yield* awaitExample;
        planId = yield* draft(input, planId, library.projectId, shop.projectId);
        made = { ...made, planId };
        yield* saveMade(made);
      }
      if (input.change) {
        made = { ...made, changes: made.changes + 1 };
        yield* saveMade(made);
        yield* changePrices(library.workspaceRoot, made.changes);
        // It looks at every plan of this computer, and a slow remote of one would hold up this one.
        yield* commander.lookAtAll().pipe(Effect.ignoreCause, Effect.forkIn(scope));
      }
      return { planId: planId! };
    },
    (effect) => effect.pipe(failed, one.withPermits(1)),
  );

  const removeProject = Effect.fnUntraced(function* (made: Made, part: "library" | "shop") {
    const project = made[part];
    if (project === null) return [];
    const { projectId, workspaceRoot } = project;
    if (projectId !== null) {
      yield* folders.deleteProject(projectId);
      yield* settings.updateProjectSettingsOverrides(projectId, () => ({}));
    }
    const files = Object.keys(PARTS[part].files);
    return yield* folders.removeFiles({ workspaceRoot, files, hasGit: true, madeParent: false });
  });

  const remove: SamplePlan["Service"]["remove"] = Effect.gen(function* () {
    const before = yield* readMade;
    if (Option.isNone(before)) return [];
    const made = before.value;
    if (made.planId !== null) {
      yield* commander
        .turnOff(made.planId)
        .pipe(Effect.catchTags({ PlanError: () => Effect.void }));
      yield* store.remove(made.planId);
    }
    const kept = [
      ...(yield* removeProject(made, "shop")),
      ...(yield* removeProject(made, "library")),
    ];
    yield* fileSystem.remove(madePath, { force: true });
    return kept;
  }).pipe(failed, one.withPermits(1), Effect.withSpan("SamplePlan.remove"));

  return SamplePlan.of({ make: makeOne, remove });
});

export const layer = Layer.effect(SamplePlan, make);
