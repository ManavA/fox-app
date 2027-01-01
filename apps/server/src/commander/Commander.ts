import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type Plan,
  type PlanAccess,
  type PlanAction,
  type PlanAsker,
  type PlanAppStatus,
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
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import {
  type AuthenticatedSession,
  isFoxWindow,
  mayApprovePlans,
  mayAskToApprovePlans,
} from "../auth/EnvironmentAuth.ts";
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
/** A remote that gives no answer must not hold up the others. */
const LOOKS_AT_ONCE = 8;
const MOST_ASKERS = 20;

const failed = (code: PlanError["code"], detail: string) => new PlanError({ code, detail });
const NOT_A_PERSON =
  "Fox does not know that this app is yours: an agent can connect one with a command too. Ask on the plan's card, then choose Allow in the Fox window on the computer itself.";
const PASSED: ReadonlySet<PlanAppStatus> = new Set(["passed", "passed-tests-changed"]);
const sameStart = (one: PlanBody["when"], other: PlanBody["when"]) =>
  one.project === other.project &&
  one.folder === other.folder &&
  one.branch === other.branch &&
  one.commits === other.commits;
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
  const path = yield* Path.Path;
  /** Held for the database and the workflow engine only, so that turning off never waits for a network. */
  const lock = yield* Semaphore.make(1);
  const askers = yield* Ref.make<
    ReadonlyMap<string, PlanAsker & { readonly proofKey: string | null }>
  >(new Map());

  const enabled = settings.getSettings.pipe(
    Effect.map((current) => current.workflowsEnabled),
    Effect.orElseSucceed(() => false),
  );
  const planAt = Effect.fnUntraced(function* (planId: string) {
    const plan = yield* store.get(planId);
    return plan ?? (yield* failed("not-found", "This plan is gone."));
  });

  const checkAgent = Effect.fnUntraced(function* ({
    agent,
    mode,
  }: {
    readonly agent: { readonly instanceId: string; readonly model: string };
    readonly mode: PlanBody["mode"];
  }) {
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
  const projectAt = Effect.fnUntraced(function* (given: ProjectId) {
    const id = yield* projectIdOf(given);
    const found = yield* projects
      .getById(id)
      .pipe(Effect.mapError((error) => failed("failed", error.message)));
    return Option.isSome(found)
      ? found.value
      : yield* failed("invalid", `There is no project ${given} in Fox.`);
  });
  /** Puts in what Fox knows of each project, so that a draft cannot call one by another's name. */
  const withProjects = Effect.fnUntraced(function* (body: PlanBody) {
    const library = yield* projectAt(body.when.project);
    const apps = yield* Effect.forEach(body.apps, (app) =>
      Effect.map(projectAt(app.project), (project) => ({ app, project })),
    );
    const titles = apps.map(({ project }) => project.title);
    return {
      ...body,
      when: { ...body.when, project: library.id, folder: library.workspaceRoot },
      apps: apps.map(({ app, project }) => ({
        ...app,
        project: project.id,
        folder: project.workspaceRoot,
        // The steps of a run carry these names, so no two may be the same.
        name:
          titles.filter((title) => title === project.title).length > 1
            ? `${project.title} (${path.basename(project.workspaceRoot)}, ${project.id.slice(0, 8)})`
            : project.title,
      })),
    } satisfies PlanBody;
  });

  const draft = Effect.fn("Commander.draft")(function* (input: {
    readonly planId?: string | undefined;
    readonly threadId: ThreadId | null;
    readonly body: PlanBody;
  }) {
    const body = yield* withProjects(input.body);
    const named = body.apps.map(({ project }) => project);
    if (new Set(named).size !== named.length) {
      return yield* failed("invalid", "A project is in the plan twice.");
    }
    if (named.includes(body.when.project)) {
      return yield* failed(
        "invalid",
        "The project whose branch starts the plan cannot be one that it changes.",
      );
    }
    yield* checkAgent(body);
    yield* git.headOf(body.when).pipe(Effect.mapError(short));
    const library = yield* git.placeOf(body.when.folder).pipe(Effect.mapError(short));
    yield* Effect.forEach(
      body.apps,
      (app) =>
        Effect.gen(function* () {
          const folder = yield* git.folderOf(app.project).pipe(Effect.mapError(short));
          if ((yield* git.commitOf(folder, "HEAD").pipe(Effect.mapError(short))) === "") {
            return yield* failed("invalid", `${app.name} is not a Git project with a commit.`);
          }
          const place = yield* git.placeOf(folder).pipe(Effect.mapError(short));
          if (place.repository === library.repository && place.prefix.startsWith(library.prefix)) {
            return yield* failed(
              "invalid",
              `${app.name} lies inside the folder whose commits start the plan, so adding its result would start the plan again.`,
            );
          }
        }),
      { discard: true },
    );
    const planId = input.planId ?? (yield* random.uuidV4());
    return yield* lock.withPermits(1)(
      Effect.gen(function* () {
        if (input.planId !== undefined) yield* planAt(input.planId);
        else if ((yield* store.list()).length >= MOST_PLANS) {
          return yield* failed("invalid", `There are ${MOST_PLANS} plans. Remove one first.`);
        }
        yield* store.draft({ planId, threadId: input.threadId, body });
        return yield* planAt(planId);
      }),
    );
  });

  /** Hands a run to the workflow engine. Asking again for the same run starts nothing new. */
  const dispatch = Effect.fnUntraced(function* (runId: string) {
    yield* definitions.refresh;
    return yield* workflows.start(ACROSS_PROJECTS, { run: runId }, { idempotencyKey: runId });
  });
  const endLost = (runId: string, reason: string) => store.endRun(runId, null, reason);

  /** Runs whose workflow ended, or gave up for good, without saying so get their end here. */
  const reconcile = Effect.fn("Commander.reconcile")(function* () {
    for (const { workflow_run_id: id, reason } of yield* store.cancels) {
      yield* workflows.cancel(id, reason).pipe(
        Effect.andThen(store.cancelled(id)),
        Effect.catchTags({ WorkflowRunNotFoundError: () => store.cancelled(id) }),
        Effect.catch((error) =>
          Effect.logWarning("A stopped plan's workflow run still goes on", { run: id, error }),
        ),
      );
    }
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

  /** What each project's agent has to read: the new commits, and earlier ones it has no result of. */
  const workFor = Effect.fnUntraced(function* (plan: Running) {
    return yield* Effect.forEach(
      plan.body.apps,
      Effect.fnUntraced(function* (app) {
        const last = yield* store.lastResult(plan.planId, plan.start, app.project);
        const folder = yield* git.folderOf(app.project, app.folder).pipe(Effect.option);
        const { commit } = last ?? { commit: null };
        const added =
          last === undefined || last.status === "unchanged"
            ? true
            : commit !== null && PASSED.has(last.status) && Option.isSome(folder)
              ? yield* git
                  .isBasedOn(folder.value, commit, "HEAD")
                  .pipe(Effect.orElseSucceed(() => false))
              : false;
        return {
          app,
          from: added ? plan.seen : last!.from,
          ...(added || commit === null ? {} : { earlier: commit }),
          isBack: last?.status === "unreachable" && Option.isSome(folder),
        };
      }),
    );
  });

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
    const missedLook = (error: PlanGitError) =>
      looked({ problem: error.problem, misses: (plan.look?.misses ?? 0) + 1 });
    // The next look compares with the same commit again, so a change in between is not lost.
    const isOpen = Effect.map(store.openRuns, (rows) =>
      rows.some((row) => row.plan_id === plan.planId),
    );

    const found = yield* Effect.gen(function* () {
      const head = yield* git.headOf(plan.body.when);
      if (yield* isOpen) return undefined;
      const work = yield* workFor(plan);
      const moved = head !== plan.seen;
      if (!moved && !work.some(({ isBack }) => isBack)) return undefined;
      const folder = yield* git.bring(plan.planId, plan.body.when, head);
      // Other folders of a shared repository move the branch too.
      const changed = moved && (yield* git.differs(folder, plan.seen, head));
      if (moved && !changed) yield* store.passOver(plan.planId, plan.approvalId, head);
      const apps = changed ? work : work.filter(({ isBack }) => isBack);
      return apps.length === 0 ? undefined : { head, apps };
    }).pipe(Effect.result);
    if (found._tag === "Failure") return yield* missedLook(found.failure);
    if (found.success === undefined) return yield* looked({});
    const { head, apps } = found.success;

    yield* lock.withPermits(1)(
      Effect.gen(function* () {
        // The network took its time: the person can have turned the plan off or changed it.
        const isCurrent = (yield* store.running).some(
          ({ planId, approvalId }) => planId === plan.planId && approvalId === plan.approvalId,
        );
        if (!isCurrent || (yield* isOpen)) return;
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
          from: plan.seen,
          to: head,
          apps,
        });
        yield* looked({});
        yield* dispatch(runId);
      }),
    );
  });

  const lookAtAll = Effect.fn("Commander.lookAtAll")(function* () {
    if (!(yield* enabled)) return;
    yield* lock.withPermits(1)(reconcile());
    yield* Effect.forEach(
      yield* store.running,
      (plan) =>
        look(plan).pipe(
          Effect.catch((error) =>
            Effect.logWarning("A plan could not start its run", { plan: plan.planId, error }),
          ),
        ),
      { concurrency: LOOKS_AT_ONCE, discard: true },
    );
  });

  const start = Effect.gen(function* () {
    const changes = yield* PubSub.subscribe(store.changed);
    while (true) {
      const busy =
        (yield* store.running).length > 0 ||
        (yield* store.openRuns).length > 0 ||
        (yield* store.cancels).length > 0;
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
        yield* workflows.cancel(row.workflow_run_id, reason).pipe(
          // With workflows off nothing can be cancelled, and the run would go on once they are on.
          Effect.catch(() => store.cancelLater(row.workflow_run_id!, reason)),
        );
      }
      yield* endLost(row.run_id, reason);
    }
  });

  /** Turning off is open to everyone who may work here. The rest is the person's alone. */
  const turnOff = Effect.fn("Commander.turnOff")(function* (planId: string) {
    yield* planAt(planId);
    yield* store.turnOff(planId);
    yield* stopRun(planId, "The plan was stopped.");
    return yield* planAt(planId);
  }, lock.withPermits(1));

  const mayApprove = Effect.fnUntraced(function* (session: AuthenticatedSession) {
    return (
      mayApprovePlans(session) ||
      (mayAskToApprovePlans(session) &&
        (yield* store.isAllowed(session.sessionId, session.proofKeyThumbprint ?? null)))
    );
  });

  const act = Effect.fn("Commander.act")(function* (
    { planId, version, action }: PlanAction,
    session: AuthenticatedSession,
    label: Effect.Effect<string>,
  ) {
    if (action === "turn-off") return yield* turnOff(planId);
    if (!(yield* mayApprove(session))) return yield* failed("not-a-person", NOT_A_PERSON);
    const by = { sessionId: session.sessionId, label: yield* label };
    const seenPlan = Effect.gen(function* () {
      const plan = yield* planAt(planId);
      return plan.version === version
        ? plan
        : yield* failed("other-version", "The plan changed. Look at it again first.");
    });
    const isBusy = Effect.map(store.openRuns, (rows) => rows.some((row) => row.plan_id === planId));
    if (action === "remove") {
      const { body } = yield* seenPlan;
      yield* lock.withPermits(1)(
        Effect.gen(function* () {
          const plan = yield* seenPlan;
          if ((yield* isBusy) || plan.state === "on") {
            return yield* failed("running", "Turn the plan off first.");
          }
          yield* store.remove(planId);
        }),
      );
      yield* git.folderOf(body.when.project, body.when.folder).pipe(
        Effect.flatMap((folder) => git.forget(folder, planId)),
        Effect.ignore,
      );
      return null;
    }

    const { body } = yield* seenPlan;
    if (!(yield* enabled)) return yield* failed("workflows-off", Workflows.OFF);
    if (action === "try" && (yield* isBusy)) {
      return yield* failed("running", "This plan is running now.");
    }
    yield* checkAgent(body);
    for (const app of body.apps) {
      yield* git.folderOf(app.project, app.folder).pipe(
        // A project that is away now is done later. One with another folder is another project.
        Effect.catch((error) =>
          error.problem === "git" ? Effect.fail(short(error)) : Effect.void,
        ),
      );
    }
    const head = yield* git.headOf(body.when).pipe(Effect.mapError(short));
    const folder = yield* git.bring(planId, body.when, head).pipe(Effect.mapError(short));
    const before = yield* git.parentOf(folder, head).pipe(Effect.mapError(short));

    return yield* lock.withPermits(1)(
      Effect.gen(function* () {
        const plan = yield* seenPlan;
        if (action === "turn-on") {
          const old =
            (plan.state === "on" || plan.state === "paused") && plan.approved !== null
              ? yield* store.bodyAt(planId, plan.approved.version)
              : undefined;
          const goesOn = old !== undefined && sameStart(old.when, body.when);
          yield* store.turnOn(planId, version, by, goesOn ? null : head);
          return yield* planAt(planId);
        }
        if (yield* isBusy) return yield* failed("running", "This plan is running now.");
        if (before === "") {
          return yield* failed("no-change-to-try", "The branch has no earlier change to try.");
        }
        const runId = yield* random.uuidV4();
        yield* store.startTry(
          {
            runId,
            planId,
            version,
            from: before,
            to: head,
            apps: body.apps.map((app) => ({ app, from: before })),
          },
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

  /** Asking is open to every app of the person. The answer comes from the Fox window alone. */
  const access = Effect.fn("Commander.access")(function* (
    input: PlanAccess,
    session: AuthenticatedSession,
    client: Effect.Effect<{ readonly label: string; readonly address: string | null }>,
  ) {
    if (input.action === "ask") {
      if (!mayAskToApprovePlans(session)) return yield* failed("not-a-person", NOT_A_PERSON);
      if (yield* mayApprove(session)) return;
      const { label, address } = yield* client;
      yield* Ref.update(
        askers,
        (all) =>
          new Map(
            [
              ...all,
              [
                session.sessionId as string,
                {
                  sessionId: session.sessionId,
                  label,
                  address,
                  proofKey: session.proofKeyThumbprint ?? null,
                },
              ] as const,
            ].slice(-MOST_ASKERS),
          ),
      );
    } else {
      if (!isFoxWindow(session)) {
        return yield* failed(
          "not-a-person",
          "Only the Fox window on the computer can answer this.",
        );
      }
      const asker = (yield* Ref.get(askers)).get(input.sessionId);
      if (asker === undefined) return yield* failed("not-found", "This app no longer asks.");
      if (input.action === "allow") yield* store.allow(asker);
      yield* Ref.update(askers, (all) => {
        const left = new Map(all);
        left.delete(input.sessionId);
        return left;
      });
    }
    yield* PubSub.publish(store.changed, undefined);
  });

  /** What this client may decide, and who asks for it. */
  const standing = Effect.fn("Commander.standing")(function* (session: AuthenticatedSession) {
    const approves = yield* mayApprove(session);
    const asking = yield* Ref.get(askers);
    return {
      mayApprove: approves,
      ...(approves || !mayAskToApprovePlans(session)
        ? {}
        : { ask: asking.has(session.sessionId) ? ("sent" as const) : ("possible" as const) }),
      ...(isFoxWindow(session) && asking.size > 0
        ? {
            askers: [...asking.values()].map(({ sessionId, label, address }) => ({
              sessionId,
              label,
              address,
            })),
          }
        : {}),
    };
  });

  const watch = (threadId: ThreadId | undefined, session: AuthenticatedSession) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const plans = Stream.fromSubscription(yield* PubSub.subscribe(store.changed));
        const switched = yield* settings.subscribeChanges;
        const now = Effect.gen(function* () {
          return {
            plans: yield* store.list(threadId === undefined ? {} : { threadId }),
            workflows: yield* enabled,
            ...(yield* standing(session)),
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
    access,
    checkAgent,
    mayApprove,
    standing,
    accessChanges: store.changed,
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
