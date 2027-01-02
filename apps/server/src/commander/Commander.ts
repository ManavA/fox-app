import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isWorkflowPlan,
  type AcrossProjectsPlan,
  type PlanChangeTrigger,
  type PlanWorkflowStep,
  type Plan,
  type PlanAccess,
  type PlanAction,
  type PlanAsker,
  type PlanAppStatus,
  type PlanBody,
  PlanError,
  type PlanList,
  type PlanLook,
  type WorkflowPlan,
} from "@t3tools/contracts/commander";
import { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { isAutomaticModel } from "@t3tools/shared/model";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Scope from "effect/Scope";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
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
import { nextScheduledRunAt } from "../scheduledTasks/Schedule.ts";
import {
  DEFAULT_LIMITS,
  modelNamed,
  modeWithin,
  type PlanRequest,
  providerNamed,
  stepIds,
} from "./planRequest.ts";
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
const NO_ANSWER: ReadonlySet<PlanAppStatus> = new Set(["not-finished", "unreachable"]);
const sameStart = (one: PlanChangeTrigger, other: PlanChangeTrigger) =>
  one.project === other.project && one.branch === other.branch && one.commits === other.commits;
const workflowApps = (body: WorkflowPlan, from: string) =>
  body.steps.map((app) => ({ app, stepId: app.id, from }));
const isManual = (body: WorkflowPlan) =>
  body.trigger === undefined || body.trigger.kind === "manual";
const permissionNames = {
  "approval-required": "Supervised",
  "auto-accept-edits": "Auto-accept edits",
  auto: "Automatic",
  "full-access": "Full access",
} satisfies Record<RuntimeMode, string>;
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
  const cancelling = yield* Semaphore.make(1);
  const scope = yield* Scope.Scope;
  const looking = new Set<string>();
  const chatChanges = yield* PubSub.unbounded<ThreadId>();
  const askers = yield* Ref.make<
    ReadonlyMap<string, PlanAsker & { readonly proofKey: string | null }>
  >(new Map());

  /** Plans that wait for the person's yes, each with the version they were asked about. */
  const asked = yield* Ref.make<ReadonlyMap<string, number>>(new Map());
  const withQuestion = (plan: Plan) =>
    Effect.map(Ref.get(asked), (all) =>
      all.get(plan.planId) === plan.version ? { ...plan, asks: true } : plan,
    );
  const ask = Effect.fn("Commander.ask")(function* (plan: Plan) {
    yield* Ref.update(asked, (all) => new Map(all).set(plan.planId, plan.version));
    yield* PubSub.publish(store.changed, undefined);
    return { ...plan, asks: true };
  });
  const answered = (planId: string) =>
    Ref.update(asked, (all) => {
      const left = new Map(all);
      left.delete(planId);
      return left;
    });
  const listed = (where: Parameters<typeof store.list>[0] = {}) =>
    Effect.flatMap(store.list(where), Effect.forEach(withQuestion));

  const enabled = settings.getSettings.pipe(
    Effect.map((current) => current.workflowsEnabled),
    Effect.orElseSucceed(() => false),
  );
  const planAt = Effect.fnUntraced(function* (planId: string) {
    const plan = yield* store.get(planId);
    return plan === undefined
      ? yield* failed("not-found", "This plan is gone.")
      : yield* withQuestion(plan);
  });

  const checkAgent = Effect.fnUntraced(function* ({
    agent,
    mode,
  }: {
    readonly agent: { readonly instanceId: string; readonly model: string };
    readonly mode: RuntimeMode;
  }) {
    if (isAutomaticModel(agent.instanceId) || isAutomaticModel(agent.model)) {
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
          .filter((slug) => !isAutomaticModel(slug))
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

  const allProjects = Effect.gen(function* () {
    const found: Array<{ readonly id: ProjectId; readonly title: string }> = [];
    for (let cursor: number | null = 0; cursor !== null;) {
      const page: Effect.Success<ReturnType<typeof projects.listPage>> = yield* projects
        .listPage({ cursor, limit: 50 })
        .pipe(Effect.mapError((error) => failed("failed", error.message)));
      found.push(...page.projects);
      cursor = page.nextCursor;
    }
    return found;
  });
  /** An agent knows a project by its name or its folder, a plan by its id. */
  const projectIdOf = Effect.fnUntraced(function* (project: ProjectId) {
    if (!isProjectPath(project)) {
      const known = yield* projects
        .getById(project)
        .pipe(Effect.mapError((error) => failed("failed", error.message)));
      if (Option.isSome(known)) return project;
      const all = yield* allProjects;
      const wanted = project.trim().toLowerCase();
      const named = all.filter(({ title }) => title.trim().toLowerCase() === wanted);
      if (named.length === 1) return named[0]!.id;
      return yield* failed(
        "invalid",
        named.length > 1
          ? `Fox has ${named.length} projects named ${project}. Use the folder of the right one.`
          : `Fox has no project ${project}. It has: ${all
              .slice(0, 20)
              .map(({ title }) => title)
              .join(", ")}.`,
      );
    }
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
  const facts = Effect.fn("Commander.facts")(function* (cursor: number) {
    const list = yield* projects
      .listPage({ cursor, limit: 50 })
      .pipe(Effect.mapError((error) => failed("failed", error.message)));
    const known = yield* providers.getProviders;
    const shown = yield* Effect.forEach(
      list.projects,
      ({ id, title, workspaceRoot }) =>
        git.branchOf(workspaceRoot).pipe(
          Effect.orElseSucceed(() => ""),
          Effect.map((branch) => ({
            id,
            title,
            workspaceRoot,
            ...(branch === "" ? {} : { branch }),
          })),
        ),
      { concurrency: LOOKS_AT_ONCE },
    );
    return {
      projects: shown,
      nextCursor: list.nextCursor,
      agents: known
        .filter(({ enabled, installed }) => enabled && installed)
        .map((provider) => ({
          instanceId: provider.instanceId,
          models: provider.models
            .filter(({ slug }) => !isAutomaticModel(slug))
            .map(({ slug, name }) => ({ slug, name })),
          permissions: (provider.supportedRuntimeModes ?? RuntimeMode.literals).map((mode) => ({
            mode,
            name: permissionNames[mode],
          })),
        })),
    };
  });
  /** Fills in what Commander left out, so that one call is enough to start work. */
  const complete = Effect.fn("Commander.complete")(function* (
    request: PlanRequest,
    chat: { readonly agent: ModelSelection | undefined; readonly mode: RuntimeMode },
  ) {
    const known = yield* providers.getProviders;
    const ready = known.filter(({ enabled, installed }) => enabled && installed);
    const usual =
      ready.find(({ instanceId }) => instanceId === chat.agent?.instanceId) ??
      ready.find(({ models }) => models.some(({ slug }) => !isAutomaticModel(slug)));
    const ids = stepIds(request.steps);
    const steps = yield* Effect.forEach(
      request.steps,
      Effect.fnUntraced(function* (step, index) {
        let wanted = step.project;
        if (wanted === undefined) {
          const all = yield* allProjects;
          if (all.length !== 1) {
            return yield* failed(
              "invalid",
              `Say which project "${step.name}" works in. There are: ${all
                .slice(0, 20)
                .map(({ title }) => title)
                .join(", ")}.`,
            );
          }
          wanted = all[0]!.id;
        }
        const project = yield* projectAt(wanted as ProjectId);
        const branch =
          step.branch ?? (yield* git.branchOf(project.workspaceRoot).pipe(Effect.mapError(short)));
        if (branch === "") {
          return yield* failed(
            "invalid",
            `${project.title} is on no Git branch, so its agents have nothing to start from. It needs Git and one commit.`,
          );
        }
        const provider =
          step.agent === undefined ? usual : providerNamed(known, step.agent.instanceId);
        if (provider === undefined) {
          return yield* failed(
            "invalid",
            `There is no agent ${step.agent?.instanceId ?? ""} here. There are: ${ready
              .map(({ instanceId }) => instanceId)
              .join(", ")}.`,
          );
        }
        const ofChat =
          provider.instanceId === chat.agent?.instanceId && !isAutomaticModel(chat.agent.model)
            ? chat.agent
            : undefined;
        const model =
          step.agent?.model === undefined
            ? undefined
            : (modelNamed(provider, step.agent.model)?.slug ?? step.agent.model);
        const first = provider.models.find(({ slug }) => !isAutomaticModel(slug))?.slug ?? "";
        const agent: ModelSelection =
          ofChat !== undefined && (model === undefined || model === ofChat.model)
            ? ofChat
            : { instanceId: provider.instanceId, model: model ?? first };
        const mode = modeWithin(step.mode, chat.mode, provider.supportedRuntimeModes);
        if (mode === undefined) {
          return yield* failed(
            "invalid",
            `${provider.displayName ?? provider.instanceId} has no permission mode as narrow as ${permissionNames[chat.mode]}, which this chat uses.`,
          );
        }
        return {
          id: ids[index]!,
          project: project.id,
          name: step.name,
          branch: branch as PlanWorkflowStep["branch"],
          task: step.task,
          agent,
          mode,
          checks: step.checks ?? [],
          ...(step.prepare === undefined ? {} : { prepare: step.prepare }),
          ...(step.env === undefined ? {} : { env: step.env }),
        } satisfies PlanWorkflowStep;
      }),
    );
    return {
      kind: "workflow",
      title: request.title,
      order: request.order ?? "sequential",
      ...(request.trigger === undefined ? {} : { trigger: request.trigger }),
      steps,
      limits: request.limits ?? DEFAULT_LIMITS,
    } satisfies WorkflowPlan;
  });
  const branches = Effect.fn("Commander.branches")(function* (input: ProjectId) {
    const project = yield* projectAt(input);
    const folder = yield* git.folderOf(project.id).pipe(Effect.mapError(short));
    return yield* git.branches(folder).pipe(Effect.mapError(short));
  });

  /** Puts in what Fox knows of each project, so that a draft cannot call one by another's name. */
  const withProjects = Effect.fnUntraced(function* (body: AcrossProjectsPlan) {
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
    } satisfies AcrossProjectsPlan;
  });

  const legacyDraft = Effect.fnUntraced(function* (input: AcrossProjectsPlan) {
    const body = yield* withProjects(input);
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
    return body;
  });

  const workflowDraft = Effect.fnUntraced(function* (body: WorkflowPlan) {
    if (new Set(body.steps.map(({ id }) => id)).size !== body.steps.length) {
      return yield* failed("invalid", "Each step needs a different ID.");
    }
    const steps = yield* Effect.forEach(body.steps, (step) =>
      Effect.gen(function* () {
        yield* checkAgent(step);
        const project = yield* projectAt(step.project);
        const located = { ...step, project: project.id, folder: project.workspaceRoot };
        yield* git.headOf({ ...located, commits: "local" }).pipe(Effect.mapError(short));
        return located;
      }),
    );
    if (body.order === "sequential") {
      const branches = new Map<ProjectId, string>();
      for (const step of steps) {
        const before = branches.get(step.project);
        if (before !== undefined && before !== step.branch) {
          return yield* failed(
            "invalid",
            "Sequential steps in the same project must use the same branch.",
          );
        }
        branches.set(step.project, step.branch);
      }
    }
    if (body.trigger?.kind === "at" && !Number.isFinite(Date.parse(body.trigger.at))) {
      return yield* failed("invalid", "Choose a valid date and time with its time zone.");
    }
    if (
      body.trigger?.kind === "daily" &&
      body.trigger.timeZone !== undefined &&
      Option.isNone(DateTime.zoneMakeNamed(body.trigger.timeZone))
    ) {
      return yield* failed("invalid", `There is no time zone ${body.trigger.timeZone}.`);
    }
    if (body.trigger?.kind !== "change") return { ...body, steps };
    const project = yield* projectAt(body.trigger.project);
    const trigger = { ...body.trigger, project: project.id, folder: project.workspaceRoot };
    yield* git.headOf(trigger).pipe(Effect.mapError(short));
    return { ...body, steps, trigger };
  });

  const draft = Effect.fn("Commander.draft")(function* (input: {
    readonly planId?: string | undefined;
    readonly threadId: ThreadId | null;
    readonly body: PlanBody;
  }) {
    const body = isWorkflowPlan(input.body)
      ? yield* workflowDraft(input.body)
      : yield* legacyDraft(input.body);
    const planId = input.planId ?? (yield* random.uuidV4());
    return yield* lock.withPermits(1)(
      Effect.gen(function* () {
        if (input.planId !== undefined) yield* planAt(input.planId);
        else if ((yield* store.list()).length >= MOST_PLANS) {
          return yield* failed("invalid", `There are ${MOST_PLANS} plans. Remove one first.`);
        }
        yield* store.draft({ planId, threadId: input.threadId, body });
        yield* answered(planId);
        return yield* planAt(planId);
      }),
    );
  });

  /** Hands a run to the workflow engine. Asking again for the same run starts nothing new. */
  const dispatch = Effect.fnUntraced(function* (runId: string) {
    yield* definitions.refresh;
    return yield* workflows.start(ACROSS_PROJECTS, { run: runId }, { idempotencyKey: runId });
  });
  const endLost = (runId: string, reason: string) => store.endRun(runId, reason);

  /** Waits for steps that are still going, so never while the lock is held. */
  const cancelStopped = Effect.gen(function* () {
    for (const { workflow_run_id: id, reason } of yield* store.cancels) {
      yield* workflows.cancel(id, reason).pipe(
        Effect.andThen(store.cancelled(id)),
        Effect.catchTags({ WorkflowRunNotFoundError: () => store.cancelled(id) }),
        // With workflows off nothing goes on. It is tried again once they are on.
        Effect.catch((error) =>
          Effect.logDebug("A stopped plan's workflow run is not cancelled yet", { run: id, error }),
        ),
      );
    }
  }).pipe(cancelling.withPermits(1));
  /** Ends what a plan has under way. Its answers count from now on, whatever still goes on. */
  const stopRuns = Effect.fnUntraced(function* (
    planId: string,
    reason: string,
    kind?: "try" | "run",
  ) {
    for (const row of yield* store.openRuns) {
      if (row.plan_id !== planId || (kind !== undefined && row.kind !== kind)) continue;
      yield* store.endRun(row.run_id, reason, row.workflow_run_id);
    }
  });

  const approveVersion = Effect.fnUntraced(function* (
    planId: string,
    version: number,
    by: Parameters<typeof store.turnOn>[2],
    seen: string | null,
  ) {
    yield* store.transaction(
      Effect.gen(function* () {
        yield* stopRuns(planId, PlanStore.TURNED_ON_ANEW, "run");
        yield* store.turnOn(planId, version, by, seen);
      }),
    );
    yield* Effect.forkIn(cancelStopped, scope);
  });

  /** Runs whose workflow ended, or gave up for good, without saying so get their end here. */
  const reconcile = Effect.fn("Commander.reconcile")(function* () {
    for (const row of yield* store.openRuns) {
      yield* Effect.gen(function* () {
        if ((yield* store.authorizedRun(row.run_id)) === undefined) {
          return yield* store.endRun(
            row.run_id,
            "This run's approval is no longer active.",
            row.workflow_run_id,
          );
        }
        const workflowRunId = row.workflow_run_id ?? (yield* dispatch(row.run_id)).runId;
        const { run } = yield* workflows.get(workflowRunId);
        if (run.endedAt !== null)
          return yield* endLost(row.run_id, run.detail ?? "It ended early.");
        if (run.status === "paused" && run.resumesAt === null) {
          yield* store.endRun(row.run_id, run.detail ?? "A step failed.", workflowRunId);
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
  type LegacyRunning = Running & { readonly body: AcrossProjectsPlan };
  type WorkflowRunning = Running & { readonly body: WorkflowPlan };

  const atDailyLimit = (planId: string, body: PlanBody, at: DateTime.Utc) =>
    Effect.map(
      store.runsSince(
        planId,
        DateTime.formatIso(DateTime.subtractDuration(at, Duration.days(1))),
        isWorkflowPlan(body),
      ),
      (count) => count >= body.limits.runsPerDay,
    );

  /** What each project's agent has to read: the new commits, and earlier ones it has no result of. */
  const workFor = Effect.fnUntraced(function* (plan: LegacyRunning) {
    return yield* Effect.forEach(
      plan.body.apps,
      Effect.fnUntraced(function* (app) {
        const last = yield* store.lastResult(plan.planId, plan.start, app.project);
        const folder = yield* git.folderOf(app.project, app.folder).pipe(Effect.option);
        const here = Option.isSome(folder);
        const open = last?.commit ?? last?.earlier ?? null;
        const isAdded = open !== null && here && (yield* git.contains(folder.value, open));
        const isKnown = open !== null && here && (yield* git.commitOf(folder.value, open)) !== "";
        const isSettled =
          last === undefined || (last.commit === null ? !NO_ANSWER.has(last.status) : isAdded);
        return {
          app,
          from: isSettled ? plan.seen : last.from,
          ...(!isSettled && isKnown && !isAdded ? { earlier: open } : {}),
          // It was away, or another version took over before it had an answer.
          isDue:
            (last?.status === "unreachable" && here) ||
            ((last?.problem === "stopped" || last?.problem === "moved") &&
              Number(last.approval_id) !== plan.approvalId),
        };
      }),
    );
  });

  /** One look at a branch: a comparison of two commits, without a model. */
  const look = Effect.fn("Commander.look")(function* (plan: LegacyRunning) {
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
      if (!moved && !work.some(({ isDue }) => isDue)) return undefined;
      const folder = yield* git.bring(plan.planId, plan.body.when, head);
      // Other folders of a shared repository move the branch too.
      const changed = moved && (yield* git.differs(folder, plan.seen, head));
      if (moved && !changed) yield* store.passOver(plan.planId, plan.approvalId, head);
      const apps = changed ? work : work.filter(({ isDue }) => isDue);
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
        if (yield* atDailyLimit(plan.planId, plan.body, at)) {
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

  const lookAtWorkflow = Effect.fn("Commander.lookAtWorkflow")(function* (plan: WorkflowRunning) {
    const { body, planId, approvalId, seen } = plan;
    const trigger = body.trigger;
    if (trigger === undefined || trigger.kind === "manual") return;
    const isOpen = Effect.map(store.openRuns, (rows) => rows.some((row) => row.plan_id === planId));
    if (yield* isOpen) return;

    const at = yield* DateTime.now;
    const looked = (look: PlanLook) =>
      plan.look?.held === look.held &&
      plan.look.problem === look.problem &&
      plan.look.misses === look.misses
        ? Effect.void
        : store.looked(planId, look);
    const found = yield* Effect.gen(function* () {
      if (trigger.kind === "interval") {
        const before = Date.parse(seen);
        return at.epochMilliseconds - before >= trigger.minutes * 60_000
          ? { head: DateTime.formatIso(at), changed: true }
          : undefined;
      }
      if (trigger.kind === "at") {
        const due = Date.parse(trigger.at);
        return Date.parse(seen) < due && at.epochMilliseconds >= due
          ? { head: DateTime.formatIso(at), changed: true }
          : undefined;
      }
      if (trigger.kind === "daily") {
        const zone =
          trigger.timeZone === undefined
            ? DateTime.zoneMakeLocal()
            : DateTime.zoneMakeNamedUnsafe(trigger.timeZone);
        // A day that the computer slept through gets one run, not one for each missed day.
        const due = nextScheduledRunAt(
          { type: "fixed_time", timeOfDay: trigger.time },
          DateTime.setZone(DateTime.makeUnsafe(Date.parse(seen)), zone),
        );
        return due !== null && DateTime.toEpochMillis(due) <= at.epochMilliseconds
          ? { head: DateTime.formatIso(at), changed: true }
          : undefined;
      }
      const head = yield* git.headOf(trigger);
      if (head === seen) return undefined;
      const folder = yield* git.bring(planId, trigger, head);
      return { head, changed: yield* git.differs(folder, seen, head) };
    }).pipe(Effect.result);

    yield* lock.withPermits(1)(
      Effect.gen(function* () {
        const isCurrent = (yield* store.running).some(
          (current) =>
            current.planId === planId && current.approvalId === approvalId && current.seen === seen,
        );
        if (!isCurrent || (yield* isOpen)) return;
        if (found._tag === "Failure") {
          return yield* looked({
            problem: found.failure.problem,
            misses: (plan.look?.misses ?? 0) + 1,
            held: false,
          });
        }
        const clear = { problem: null, misses: 0, held: false };
        if (found.success === undefined) return yield* looked(clear);
        const { head, changed } = found.success;
        if (!changed) {
          yield* store.passOver(planId, approvalId, head);
          return yield* looked(clear);
        }
        if (yield* atDailyLimit(planId, body, at)) return yield* looked({ ...clear, held: true });
        const runId = yield* random.uuidV4();
        yield* store.startRun({
          runId,
          planId,
          approvalId,
          version: plan.version,
          kind: "run",
          from: seen,
          to: head,
          apps: workflowApps(body, seen),
        });
        yield* looked(clear);
        yield* dispatch(runId);
      }),
    );
  });

  const lookAtAll = Effect.fn("Commander.lookAtAll")(function* () {
    if (!(yield* enabled)) return;
    yield* lock.withPermits(1)(reconcile());
    yield* Effect.forkIn(cancelStopped, scope);
    yield* Effect.forEach(
      (yield* store.running).filter(({ planId }) => !looking.has(planId)),
      (plan) =>
        Effect.suspend(() => {
          looking.add(plan.planId);
          const body = plan.body;
          return isWorkflowPlan(body) ? lookAtWorkflow({ ...plan, body }) : look({ ...plan, body });
        }).pipe(
          Effect.ensuring(Effect.sync(() => looking.delete(plan.planId))),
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
        (yield* store.running).some(({ body }) => !isWorkflowPlan(body) || !isManual(body)) ||
        (yield* store.openRuns).length > 0 ||
        (yield* store.cancels).length > 0;
      if (!busy) {
        yield* PubSub.take(changes);
        continue;
      }
      yield* lookAtAll().pipe(
        Effect.catchCause((cause) => Effect.logWarning("Could not look at the plans", cause)),
        // A remote that is slow now must not put off the next look at the other plans.
        Effect.forkIn(scope),
      );
      yield* Effect.sleep(LOOK_EVERY);
    }
  });

  /** Turning off is open to everyone who may work here. The rest is the person's alone. */
  const turnOff = Effect.fn("Commander.turnOff")(function* (planId: string) {
    yield* planAt(planId);
    yield* answered(planId);
    yield* store.transaction(
      Effect.gen(function* () {
        yield* store.turnOff(planId);
        yield* stopRuns(planId, PlanStore.STOPPED);
      }),
    );
    yield* Effect.forkIn(cancelStopped, scope);
    return yield* planAt(planId);
  }, lock.withPermits(1));

  const mayApprove = Effect.fnUntraced(function* (session: AuthenticatedSession) {
    return (
      mayApprovePlans(session) ||
      (mayAskToApprovePlans(session) &&
        (yield* store.isAllowed(session.sessionId, session.proofKeyThumbprint ?? null)))
    );
  });

  const registerChat = Effect.fn("Commander.registerChat")(function* (
    threadId: ThreadId,
    session: AuthenticatedSession,
  ) {
    if (!(yield* mayApprove(session))) return yield* failed("not-a-person", NOT_A_PERSON);
    if (yield* store.isCommanderChat(threadId)) return;
    if (!(yield* store.registerCommanderChat(threadId))) {
      return yield* failed("invalid", "Commander already has a chat or this chat is unavailable.");
    }
    yield* PubSub.publish(chatChanges, threadId);
  });

  const moveChat = Effect.fn("Commander.moveChat")(function* (from: ThreadId, to: ThreadId) {
    yield* store.moveCommanderChat(from, to);
    yield* PubSub.publish(store.changed, undefined);
    yield* PubSub.publish(chatChanges, to);
  });

  /** Plans and Workflows belong together, so a plan that starts switches Workflows on. */
  const needsWorkflows = Effect.gen(function* () {
    if (yield* enabled) return;
    yield* settings
      .updateSettings({ workflowsEnabled: true })
      .pipe(
        Effect.mapError((error) =>
          failed(
            "workflows-off",
            settings.managedPolicy === undefined
              ? error.message
              : "An administrator turned Workflows off on this computer, so plans cannot run.",
          ),
        ),
      );
    if (!(yield* enabled)) return yield* failed("workflows-off", Workflows.OFF);
    // The engine hears of the switch a moment later.
    yield* workflows.list().pipe(
      Effect.retry({ times: 100, schedule: Schedule.spaced("100 millis") }),
      Effect.mapError((error) => failed("workflows-off", error.message)),
    );
  });

  /** What `by` said yes to. Callers check first that `by` may say it. */
  const carryOut = Effect.fn("Commander.carryOut")(function* (
    { planId, version, action }: PlanAction,
    by: PlanStore.Approver,
  ): Effect.fn.Return<Plan | null, PlanError> {
    const seenPlan = Effect.gen(function* () {
      const plan = yield* planAt(planId);
      return plan.version === version
        ? plan
        : yield* failed("other-version", "The plan changed. Look at it again first.");
    });
    const isBusy = Effect.map(store.openRuns, (rows) => rows.some((row) => row.plan_id === planId));
    if (action === "remove") {
      const { body } = yield* seenPlan;
      const folders = new Set(yield* store.foldersOf(planId));
      yield* lock.withPermits(1)(
        Effect.gen(function* () {
          const plan = yield* seenPlan;
          if ((yield* isBusy) || plan.state === "on") {
            return yield* failed("running", "Turn the plan off first.");
          }
          yield* store.remove(planId);
        }),
      );
      const trigger = isWorkflowPlan(body) ? body.trigger : body.when;
      if (trigger && "project" in trigger) {
        const now = yield* git.folderOf(trigger.project).pipe(Effect.option);
        if (Option.isSome(now)) folders.add(now.value);
      }
      yield* Effect.forEach(folders, (folder) => git.forget(folder, planId), { discard: true });
      return null;
    }

    const shown = yield* seenPlan;
    const { body } = shown;
    yield* needsWorkflows;
    yield* answered(planId);
    if (action === "start" && !(shown.state === "on" && shown.approved?.version === version)) {
      // One yes is enough: a plan for now starts at once, one with a trigger waits for it.
      const on = yield* carryOut({ planId, version, action: "turn-on" }, by);
      return isWorkflowPlan(body) && isManual(body)
        ? yield* carryOut({ planId, version, action: "start" }, by)
        : on;
    }
    if ((action === "try" || action === "start") && (yield* isBusy)) {
      return yield* failed("running", "This plan is running now.");
    }
    const launch = (runId: string) =>
      dispatch(runId).pipe(
        Effect.catch((error) =>
          Effect.andThen(endLost(runId, error.message), failed("failed", error.message)),
        ),
      );
    const unchangedPlan = Effect.gen(function* () {
      const plan = yield* seenPlan;
      if (plan.updatedAt !== shown.updatedAt) {
        return yield* failed("other-version", "The plan was changed or turned off meanwhile.");
      }
      return plan;
    });
    const checkFolders = Effect.fnUntraced(function* (
      locations: ReadonlyArray<{
        readonly project: ProjectId;
        readonly folder?: string;
      }>,
    ) {
      for (const { project, folder } of locations) {
        const found = yield* Effect.result(git.folderOf(project, folder));
        // A project that is away now is done later. One that moved needs a yes to its new folder.
        if (found._tag === "Success" || found.failure.problem === "unreachable") continue;
        if (found.failure.problem === "moved") {
          yield* draft({ planId, threadId: shown.threadId, body });
          return yield* failed(
            "other-version",
            "A project has another folder now. The card shows it. Look at it, then choose again.",
          );
        }
        return yield* short(found.failure);
      }
    });

    if (isWorkflowPlan(body)) {
      const trigger = body.trigger?.kind === "change" ? body.trigger : undefined;
      if (action === "start" && !isManual(body)) {
        return yield* failed("invalid", "Only a manual plan starts from its card.");
      }
      yield* Effect.forEach(body.steps, checkAgent, { discard: true });
      yield* checkFolders(trigger === undefined ? body.steps : [trigger, ...body.steps]);
      const at = yield* DateTime.now;
      if (
        action === "turn-on" &&
        body.trigger?.kind === "at" &&
        Date.parse(body.trigger.at) <= at.epochMilliseconds
      ) {
        return yield* failed("invalid", "Choose a future time before turning on this plan.");
      }
      const now = DateTime.formatIso(at);
      const to =
        trigger === undefined ? now : yield* git.headOf(trigger).pipe(Effect.mapError(short));
      let from = to;
      let target = to;
      if (trigger !== undefined) {
        const folder = yield* git.bring(planId, trigger, to).pipe(Effect.mapError(short));
        if (action === "try") {
          target = yield* git.lastChange(folder, to).pipe(Effect.mapError(short));
          from = yield* git.parentOf(folder, target).pipe(Effect.mapError(short));
          if (from === "")
            return yield* failed("no-change-to-try", "The branch has no earlier change to try.");
        }
      }
      return yield* lock.withPermits(1)(
        Effect.gen(function* () {
          const plan = yield* unchangedPlan;
          if (action === "turn-on") {
            const old =
              (plan.state === "on" || plan.state === "paused") && plan.approved !== null
                ? yield* store.bodyAt(planId, plan.approved.version)
                : undefined;
            const sameTrigger =
              old !== undefined &&
              isWorkflowPlan(old) &&
              trigger !== undefined &&
              old.trigger?.kind === "change" &&
              sameStart(old.trigger, trigger);
            yield* approveVersion(planId, version, by, sameTrigger ? null : to);
            return yield* planAt(planId);
          }
          if (yield* isBusy) return yield* failed("running", "This plan is running now.");
          if (yield* atDailyLimit(planId, body, at)) {
            return yield* failed("invalid", "This plan reached its daily run limit.");
          }
          const runId = yield* random.uuidV4();
          const run = { runId, planId, version, from, to: target, apps: workflowApps(body, from) };
          if (action === "start") {
            const approved = (yield* store.running).find(
              (candidate) => candidate.planId === planId && candidate.version === version,
            );
            if (plan.state !== "on" || approved === undefined) {
              return yield* failed("invalid", "Turn this version on before starting it.");
            }
            yield* store.startRun({ ...run, approvalId: approved.approvalId, kind: "run" });
          } else {
            yield* store.startTry(run, by);
          }
          yield* launch(runId);
          return yield* planAt(planId);
        }),
      );
    }

    if (action === "start")
      return yield* failed("invalid", "This plan starts when its branch changes.");
    yield* checkAgent(body);
    yield* checkFolders([body.when, ...body.apps]);
    const head = yield* git.headOf(body.when).pipe(Effect.mapError(short));
    const folder = yield* git.bring(planId, body.when, head).pipe(Effect.mapError(short));
    const change = yield* git.lastChange(folder, head).pipe(Effect.mapError(short));
    const before = yield* git.parentOf(folder, change).pipe(Effect.mapError(short));

    return yield* lock.withPermits(1)(
      Effect.gen(function* () {
        const plan = yield* unchangedPlan;
        if (action === "turn-on") {
          const old =
            (plan.state === "on" || plan.state === "paused") && plan.approved !== null
              ? yield* store.bodyAt(planId, plan.approved.version)
              : undefined;
          const goesOn =
            old !== undefined && !isWorkflowPlan(old) && sameStart(old.when, body.when);
          yield* approveVersion(planId, version, by, goesOn ? null : head);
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
            to: change,
            apps: body.apps.map((app) => ({ app, from: before })),
          },
          by,
        );
        yield* launch(runId);
        return yield* planAt(planId);
      }),
    );
  });

  const act = Effect.fn("Commander.act")(function* (
    action: PlanAction,
    session: AuthenticatedSession,
    label: Effect.Effect<string>,
  ) {
    if (action.action === "turn-off") return yield* turnOff(action.planId);
    if (!(yield* mayApprove(session))) return yield* failed("not-a-person", NOT_A_PERSON);
    return yield* carryOut(action, { sessionId: session.sessionId, label: yield* label });
  });

  /**
   * Starts a plan that the person asked for in a chat, or from a terminal. The permission mode decides,
   * as for every other tool: with Full access it starts at once, otherwise its card asks one time.
   */
  const startFromChat = Effect.fn("Commander.startFromChat")(function* (
    planId: string,
    chat: {
      readonly threadId: ThreadId | null;
      readonly asksFirst: boolean;
      readonly label: string;
    },
  ) {
    const plan = yield* planAt(planId);
    if (plan.threadId !== chat.threadId) {
      return yield* failed("invalid", "This plan belongs to a different chat.");
    }
    if (chat.asksFirst) return yield* ask(plan);
    const by = { sessionId: `chat:${chat.threadId ?? plan.planId}`, label: chat.label };
    return yield* carryOut({ planId, version: plan.version, action: "start" }, by);
  });

  /** Asking is open to every app of the person. The answer comes from the Fox window alone. */
  const access = Effect.fn("Commander.access")(function* (
    input: PlanAccess,
    session: AuthenticatedSession,
    client: Effect.Effect<{ readonly label: string; readonly address: string | null }>,
  ) {
    if (input.action === "register-commander") return yield* registerChat(input.threadId, session);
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
            plans: yield* listed(threadId === undefined ? {} : { threadId }),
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
    complete,
    facts,
    branches,
    act,
    startFromChat,
    access,
    registerChat,
    moveChat,
    chatChanges: Stream.fromPubSub(chatChanges),
    liveChat: store.liveCommanderChat,
    isChat: store.isCommanderChat,
    checkAgent,
    mayApprove,
    standing,
    accessChanges: store.changed,
    turnOff,
    watch,
    start,
    lookAtAll,
    list: listed(),
    overview: store.overview,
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
