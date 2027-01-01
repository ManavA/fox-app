import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type Plan,
  type PlanAction,
  type PlanBody,
  PlanError,
  type PlanList,
  type PlanLook,
} from "@t3tools/contracts/commander";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { type AuthenticatedSession, mayApprovePlans } from "../auth/EnvironmentAuth.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import { isProjectPath } from "../workflows/WorkflowAgents.ts";
import * as WorkflowRuntime from "../workflows/WorkflowRuntime.ts";
import * as Workflows from "../workflows/Workflows.ts";
import { makePlanGit, type PlanGitError } from "./planGit.ts";
import { ACROSS_PROJECTS } from "./PlanRuns.ts";
import * as PlanStore from "./PlanStore.ts";

const LOOK_EVERY = Duration.minutes(1);
const MOST_PLANS = 50;

const failed = (code: PlanError["code"], detail: string) => new PlanError({ code, detail });
const NOT_A_PERSON =
  "Only you can do this, in an app that Fox knows is yours. This one was let in by a command, which an agent can run too. Use the Fox app on the computer itself, or pair this device again from its Settings.";
const isAutomatic = (name: string) => /^auto(?:matic)?$/iu.test(name.trim());
const short = (error: PlanGitError) => failed("failed", error.detail);

const make = Effect.gen(function* () {
  const store = yield* PlanStore.PlanStore;
  const git = yield* makePlanGit;
  const workflows = yield* Workflows.Workflows;
  const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const projects = yield* ProjectService.ProjectService;
  const settings = yield* ServerSettings.ServerSettingsService;
  const random = yield* SecureRandom.SecureRandom;
  const lock = yield* Semaphore.make(1);

  const enabled = settings.getSettings.pipe(
    Effect.map((current) => current.workflowsEnabled),
    Effect.orElseSucceed(() => false),
  );
  const planAt = Effect.fnUntraced(function* (planId: string) {
    const plan = yield* store.get(planId);
    return plan ?? (yield* failed("not-found", "This plan is gone."));
  });

  const checkAgent = Effect.fnUntraced(function* ({ agent, mode }: PlanBody) {
    if (isAutomatic(agent.instanceId) || isAutomatic(agent.model)) {
      return yield* failed("invalid", 'A plan names its agent and model. "Automatic" is neither.');
    }
    const known = yield* providers.getProviders;
    const provider = known.find(({ instanceId }) => instanceId === agent.instanceId);
    if (provider === undefined || !provider.enabled || !provider.installed) {
      return yield* failed(
        "invalid",
        `There is no agent ${agent.instanceId} here. There are: ${known
          .filter((candidate) => candidate.enabled && candidate.installed)
          .map(({ instanceId }) => instanceId)
          .join(", ")}.`,
      );
    }
    if (!provider.models.some(({ slug }) => slug === agent.model)) {
      return yield* failed(
        "invalid",
        `${agent.instanceId} has no model ${agent.model}. It has: ${provider.models
          .map(({ slug }) => slug)
          .filter((slug) => !isAutomatic(slug))
          .join(", ")}.`,
      );
    }
    if (
      provider.supportedRuntimeModes !== undefined &&
      !provider.supportedRuntimeModes.includes(mode)
    ) {
      return yield* failed("invalid", `${agent.instanceId} cannot run in the mode ${mode}.`);
    }
  });

  /** An agent knows a project by its folder, a plan by its id. */
  const projectIdOf = Effect.fnUntraced(function* (project: ProjectId) {
    if (!isProjectPath(project)) return project;
    const found = yield* projects
      .getByWorkspaceRoot(project)
      .pipe(Effect.mapError((error) => failed("failed", error.message)));
    return Option.isSome(found)
      ? found.value.id
      : yield* failed("invalid", `No project in Fox has the folder ${project}.`);
  });
  const withProjectIds = Effect.fnUntraced(function* (body: PlanBody) {
    return {
      ...body,
      when: { ...body.when, project: yield* projectIdOf(body.when.project) },
      apps: yield* Effect.forEach(body.apps, (app) =>
        Effect.map(projectIdOf(app.project), (project) => ({ ...app, project })),
      ),
    } satisfies PlanBody;
  });

  const draft = Effect.fn("Commander.draft")(function* (input: {
    readonly planId?: string | undefined;
    readonly threadId: ThreadId | null;
    readonly body: PlanBody;
  }) {
    const body = yield* withProjectIds(input.body);
    const named = body.apps.map(({ project }) => project);
    if (new Set(named).size !== named.length) {
      return yield* failed("invalid", "A project is in the plan twice.");
    }
    // The steps of a run carry these names.
    if (new Set(body.apps.map(({ name }) => name)).size !== named.length) {
      return yield* failed("invalid", "Two projects in the plan have the same name.");
    }
    if (named.includes(body.when.project)) {
      return yield* failed(
        "invalid",
        "The project whose branch starts the plan cannot be one that it changes.",
      );
    }
    yield* checkAgent(body);
    yield* git.headOf(body.when).pipe(Effect.mapError(short));
    yield* Effect.forEach(
      body.apps,
      (app) =>
        git.folderOf(app.project).pipe(
          Effect.flatMap((folder) => git.commitOf(folder, "HEAD")),
          Effect.mapError(short),
          Effect.filterOrFail(
            (head) => head !== "",
            () => failed("invalid", `${app.name} is not a Git project with a commit.`),
          ),
        ),
      { discard: true },
    );
    const planId = input.planId ?? (yield* random.uuidV4());
    if (input.planId !== undefined) yield* planAt(input.planId);
    else if ((yield* store.list()).length >= MOST_PLANS) {
      return yield* failed("invalid", `There are ${MOST_PLANS} plans. Remove one first.`);
    }
    yield* store.draft({ planId, threadId: input.threadId, body });
    return yield* planAt(planId);
  }, lock.withPermits(1));

  /** Hands a run to the workflow engine. Asking again for the same run starts nothing new. */
  const dispatch = Effect.fnUntraced(function* (runId: string) {
    yield* definitions.refresh;
    return yield* workflows.start(ACROSS_PROJECTS, { run: runId }, { idempotencyKey: runId });
  });
  const endLost = (runId: string, reason: string) => store.endRun(runId, null, reason);

  /** Runs whose workflow ended, or gave up for good, without saying so get their end here. */
  const reconcile = Effect.fn("Commander.reconcile")(function* () {
    for (const row of yield* store.openRuns) {
      yield* Effect.gen(function* () {
        const workflowRunId = row.workflow_run_id ?? (yield* dispatch(row.run_id)).runId;
        const { run } = yield* workflows.get(workflowRunId);
        if (run.endedAt !== null)
          return yield* endLost(row.run_id, run.detail ?? "It ended early.");
        if (run.status === "paused" && run.resumesAt === null) {
          yield* workflows.cancel(workflowRunId, run.detail ?? "A step failed.");
        }
      }).pipe(
        Effect.catchTags({
          WorkflowRunNotFoundError: () => endLost(row.run_id, "Its workflow run is gone."),
        }),
        Effect.catch((error) =>
          Effect.logWarning("A plan's run could not be looked at", { run: row.run_id, error }),
        ),
      );
    }
  });

  type Running = Effect.Success<typeof store.running>[number];

  /** One look at a branch: a comparison of two commits, without a model. */
  const look = Effect.fn("Commander.look")(function* (plan: Running) {
    const at = yield* DateTime.now;
    const looked = (found: Partial<PlanLook>) => {
      const look = { problem: null, misses: 0, held: false, ...found };
      // Most looks find nothing new, and then nobody has to hear of them.
      return plan.look?.problem === look.problem &&
        plan.look.misses === look.misses &&
        plan.look.held === look.held
        ? Effect.void
        : store.looked(plan.planId, look);
    };
    const head = yield* git.headOf(plan.body.when).pipe(Effect.result);
    if (head._tag === "Failure") {
      return yield* looked({
        problem: head.failure.problem,
        misses: (plan.look?.misses ?? 0) + 1,
      });
    }
    // The next look compares with the same commit again, so a change in between is not lost.
    if ((yield* store.openRuns).some((row) => row.plan_id === plan.planId))
      return yield* looked({});
    const missed = yield* store.missed(plan.planId, plan.version);
    const moved = head.success !== plan.seen;
    const back = moved
      ? []
      : yield* Effect.filter(
          plan.body.apps.filter(({ project }) => missed.has(project)),
          (app) =>
            git.folderOf(app.project).pipe(
              Effect.as(true),
              Effect.orElseSucceed(() => false),
            ),
        );
    if (!moved && back.length === 0) return yield* looked({});
    const today = DateTime.formatIso(DateTime.subtractDuration(at, Duration.days(1)));
    if ((yield* store.runsSince(plan.planId, today)) >= plan.body.limits.runsPerDay) {
      return yield* looked({ held: true });
    }
    const runId = yield* random.uuidV4();
    yield* store.startRun({
      runId,
      planId: plan.planId,
      version: plan.version,
      kind: "run",
      approvalId: plan.approvalId,
      // An app that was away still needs the changes it missed.
      from: missed.values().next().value ?? plan.seen,
      to: head.success,
      apps: moved ? plan.body.apps : back,
    });
    yield* looked({});
    yield* dispatch(runId);
  });

  const lookAtAll = Effect.fn("Commander.lookAtAll")(function* () {
    if (!(yield* enabled)) return;
    yield* reconcile();
    for (const plan of yield* store.running) {
      yield* look(plan).pipe(
        Effect.catch((error) =>
          Effect.logWarning("A plan could not start its run", { plan: plan.planId, error }),
        ),
      );
    }
  }, lock.withPermits(1));

  const start = Effect.gen(function* () {
    const changes = yield* PubSub.subscribe(store.changed);
    while (true) {
      const busy = (yield* store.running).length > 0 || (yield* store.openRuns).length > 0;
      if (!busy) {
        yield* PubSub.take(changes);
        continue;
      }
      yield* lookAtAll().pipe(
        Effect.catchCause((cause) => Effect.logWarning("Could not look at the plans", cause)),
      );
      yield* Effect.sleep(LOOK_EVERY);
    }
  });

  const stopRun = Effect.fnUntraced(function* (planId: string, reason: string) {
    for (const row of yield* store.openRuns) {
      if (row.plan_id !== planId) continue;
      if (row.workflow_run_id !== null) {
        yield* workflows
          .cancel(row.workflow_run_id, reason)
          .pipe(
            Effect.catch((error) =>
              Effect.logWarning("A plan's workflow run could not be cancelled", { planId, error }),
            ),
          );
      }
      yield* endLost(row.run_id, reason);
    }
  });

  /** Turning off is open to everyone who may work here. The rest is the person's alone. */
  const turnOff = Effect.fn("Commander.turnOff")(function* (planId: string) {
    yield* planAt(planId);
    yield* store.setState(planId, "off");
    yield* stopRun(planId, "The plan was stopped.");
    return yield* planAt(planId);
  }, lock.withPermits(1));

  const act = Effect.fn("Commander.act")(function* (
    { planId, version, action }: PlanAction,
    session: AuthenticatedSession,
    label: Effect.Effect<string>,
  ) {
    if (action === "turn-off") return yield* turnOff(planId);
    if (!mayApprovePlans(session)) return yield* failed("not-a-person", NOT_A_PERSON);
    const by = { sessionId: session.sessionId, label: yield* label };
    return yield* lock.withPermits(1)(
      Effect.gen(function* () {
        const plan = yield* planAt(planId);
        if (plan.version !== version) {
          return yield* failed("other-version", "The plan changed. Look at it again first.");
        }
        const busy = (yield* store.openRuns).some((row) => row.plan_id === planId);
        if (action === "remove") {
          if (busy || plan.state === "on") {
            return yield* failed("running", "Turn the plan off first.");
          }
          yield* store.remove(planId);
          return null;
        }
        if (!(yield* enabled)) return yield* failed("workflows-off", Workflows.OFF);
        yield* checkAgent(plan.body);
        const head = yield* git.headOf(plan.body.when).pipe(Effect.mapError(short));
        if (action === "turn-on") {
          yield* store.turnOn(planId, version, by, head);
          return yield* planAt(planId);
        }
        if (busy) return yield* failed("running", "This plan is running now.");
        const folder = yield* git.bring(planId, plan.body.when).pipe(Effect.mapError(short));
        const before = yield* git.parentOf(folder, head).pipe(Effect.mapError(short));
        if (before === "") {
          return yield* failed("no-change-to-try", "The branch has no earlier change to try.");
        }
        const runId = yield* random.uuidV4();
        yield* store.startTry(
          { runId, planId, version, from: before, to: head, apps: plan.body.apps },
          by,
        );
        yield* dispatch(runId).pipe(
          Effect.catch((error) =>
            Effect.andThen(endLost(runId, error.message), failed("failed", error.message)),
          ),
        );
        return yield* planAt(planId);
      }),
    );
  });

  const watch = (threadId: ThreadId | undefined, mayApprove: boolean) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const plans = Stream.fromSubscription(yield* PubSub.subscribe(store.changed));
        const switched = yield* settings.subscribeChanges;
        const now = Effect.gen(function* () {
          return {
            plans: yield* store.list(threadId === undefined ? {} : { threadId }),
            workflows: yield* enabled,
            mayApprove,
          } satisfies PlanList;
        });
        return Stream.concat(
          Stream.fromEffect(now),
          Stream.merge(
            Stream.map(plans, () => undefined),
            Stream.map(switched, () => undefined),
          ).pipe(
            Stream.debounce("50 millis"),
            Stream.mapEffect(() => now),
          ),
        );
      }),
    );

  return {
    draft,
    act,
    turnOff,
    watch,
    start,
    lookAtAll,
    list: store.list(),
    get: (planId: string): Effect.Effect<Plan, PlanError> => planAt(planId),
  };
});

export class Commander extends Context.Service<Commander, Effect.Success<typeof make>>()(
  "t3/commander/Commander",
) {}

export const layer = Layer.effect(Commander, make);
/** Looks at the branches while the server runs. */
export const layerLooks = Layer.effectDiscard(
  Commander.pipe(Effect.flatMap((commander) => Effect.forkScoped(commander.start))),
);
