import {
  CommandId,
  MessageId,
  type ProjectId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  type Goal,
  type GoalAction,
  GoalError,
  type GoalList,
  type GoalProposal,
  type GoalReview,
  type GoalStart,
  type GoalStopReason,
  isGoalOver,
} from "@t3tools/contracts/goal";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import type { NodeId } from "@t3tools/contracts/baseSchemas";
import { resolveAtUsageLimit } from "@t3tools/contracts/settings";
import { limitContinuationChoices } from "@t3tools/shared/usageLimits";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as BotChats from "../bots/BotChats.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { ProcessRunner } from "../processRunner.ts";
import * as Project from "../project/ProjectService.ts";
import { WorktreeSetupTracker } from "../project/WorktreeSetupTracker.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Swarms from "../swarm/Swarms.ts";
import { makeRaceGit } from "../swarm/RaceGit.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import {
  checkName,
  editedTestFiles,
  failureSignature,
  proposeChecks,
  runCheck,
} from "./GoalChecks.ts";
import { easierTests } from "./easierTests.ts";
import { type Approach, continuePrompt, readVerdict, reviewPrompt } from "./goalPrompts.ts";
import {
  GOAL_PAUSED,
  GOAL_STOPPED,
  type GoalTrouble,
  TIME_UP,
  TOKENS_UP,
  troubleAfter,
} from "./goalStops.ts";
import { makeFileState } from "./fileState.ts";
import * as GoalStore from "./GoalStore.ts";

const LOOK_EVERY = "5 seconds";
const FILES_LOOK_EVERY = "15 seconds";
const REVIEW_LIMIT_MS = 15 * 60_000;
const REVIEW_LOOK = "1 second";
/** A longer gap between two looks means the computer slept. */
const SLEPT_MS = 60_000;
/** Workers that just ended still have to wake their lead. */
const WORKERS_SETTLE_MS = 15_000;
const LIMIT_GRACE_MS = 60_000;

type Stored = GoalStore.StoredGoal;

export class Goals extends Context.Service<
  Goals,
  {
    /** The checks the project declares, and the ones its last goal used. */
    readonly propose: (input: {
      readonly projectId: ProjectId;
      readonly threadId?: ThreadId | undefined;
    }) => Effect.Effect<GoalProposal, GoalError>;
    readonly start: (input: GoalStart) => Effect.Effect<Goal, GoalError>;
    readonly act: (input: GoalAction) => Effect.Effect<Goal, GoalError>;
    /** One chat's goal with its turns, or every goal that a chat still shows. */
    readonly list: (threadId?: ThreadId) => Effect.Effect<GoalList, GoalError>;
    /** Subscribed once this returns, so look after it. */
    readonly subscribeChanges: Effect.Effect<Stream.Stream<void>, never, Scope.Scope>;
    /** Compares a chat's files with its last results. */
    readonly lookAtFiles: (threadId: ThreadId) => Effect.Effect<void>;
    /** The list now and after every change. One chat's files are looked at while someone has it open. */
    readonly watch: (threadId?: ThreadId) => Stream.Stream<GoalList, GoalError>;
  }
>()("t3/goals/Goals") {}

const refuse = (message: string) => new GoalError({ message });
const isGoalError = Schema.is(GoalError);
const saved = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.mapError((error) =>
      isGoalError(error) ? error : refuse("The goal could not be read or saved."),
    ),
  );

const isTerminal = (run: OrchestrationV2Run) => run.completedAt !== null;
const isRunning = (goal: Goal) =>
  (goal.status === "working" || goal.status === "checking" || goal.status === "reviewing") &&
  !goal.needsYou &&
  !goal.held;

const workedMsAt = (goal: Goal, now: number) =>
  goal.workedMs +
  (goal.workingSince === null ? 0 : Math.max(0, now - Date.parse(goal.workingSince)));

/** The goal with its clock started or stopped to fit its status. */
const clocked = (goal: Goal, now: number): Goal => {
  const running = isRunning(goal);
  if (running === (goal.workingSince !== null)) return goal;
  return running
    ? { ...goal, workingSince: DateTime.formatIso(DateTime.makeUnsafe(now)) }
    : { ...goal, workedMs: Math.round(workedMsAt(goal, now)), workingSince: null };
};

const sameChecks = (left: Goal["checks"], right: Goal["checks"]) =>
  JSON.stringify(left) === JSON.stringify(right);

const missingFrom = (results: Goal["results"]) =>
  results.flatMap(({ check, status }) =>
    status === "passed"
      ? []
      : [
          status === "failed"
            ? `${checkName(check)} fails`
            : status === "timed-out"
              ? `${checkName(check)} takes too long`
              : `${checkName(check)} could not run`,
        ],
  );

const agentName = (selection: ModelSelection) => `${selection.instanceId} ${selection.model}`;

/** The limit that this goal has used up, if any. */
const usedUpLimit = (
  { goal, from }: Pick<Stored, "goal" | "from">,
  now: number,
): GoalStopReason | null => {
  const { minutes, turns, tokens } = goal.limits;
  if (minutes !== undefined && workedMsAt(goal, now) - from.workedMs >= minutes * 60_000)
    return "time";
  if (turns !== undefined && goal.turns - from.turns >= turns) return "turns";
  if (tokens !== undefined && (goal.tokens ?? 0) - from.tokens >= tokens) return "tokens";
  return null;
};

const make = Effect.gen(function* () {
  const store = yield* GoalStore.GoalStore;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const bots = yield* BotChats.BotChats;
  const orchestrator = yield* OrchestratorMcpService.OrchestratorMcpService;
  const providers = yield* ProviderRegistry;
  const projects = yield* Project.ProjectService;
  const settings = yield* ServerSettings.ServerSettingsService;
  const setup = yield* WorktreeSetupTracker;
  const policy = yield* BackgroundPolicy.BackgroundPolicy;
  const hereId = yield* (yield* ServerEnvironment.ServerEnvironment).getEnvironmentId;
  const swarms = yield* Swarms.Swarms;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const goalGit = yield* makeRaceGit;
  const fileState = yield* makeFileState;
  const random = yield* SecureRandom.SecureRandom;
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path | ProcessRunner>();
  const layerScope = yield* Effect.scope;
  const writing = yield* Semaphore.make(1);
  const changed = yield* PubSub.sliding<void>(1);
  const announce = PubSub.publish(changed, undefined).pipe(Effect.asVoid);
  const looks = yield* Queue.sliding<void>(1);
  const jobs = new Map<string, Fiber.Fiber<void>>();
  const again = new Set<string>();
  /** The chats with an open goal, so events of other chats cost nothing. */
  const watched = new Map<ThreadId, string>();
  const troubles = new Map<string, GoalTrouble>();
  /** What a running turn used so far, by the input size of each of its requests. */
  const requests = new Map<
    string,
    { readonly runId: RunId; readonly sizes: Map<string, number> }
  >();
  const filesSeen = new Map<
    ThreadId,
    { readonly print: string; readonly files: string; readonly filesChanged: boolean | null }
  >();
  const workersSeen = new Map<ThreadId, number>();

  const change = Effect.fnUntraced(function* (
    goalId: string,
    next: (row: Stored) => Stored | null,
  ) {
    return yield* writing.withPermits(1)(
      Effect.gen(function* () {
        const row = yield* store.get(goalId);
        if (row === undefined) return undefined;
        const changedRow = next(row);
        if (changedRow === null || changedRow === row) return row;
        const now = yield* Clock.currentTimeMillis;
        const goal = clocked(changedRow.goal, now);
        const result = {
          ...changedRow,
          goal: { ...goal, updatedAt: DateTime.formatIso(DateTime.makeUnsafe(now)) },
        };
        yield* store.save(result);
        if (isGoalOver(goal.status)) watched.delete(goal.threadId);
        else watched.set(goal.threadId, goalId);
        yield* announce;
        return result;
      }),
    );
  });
  const changeGoal = (goalId: string, fields: Partial<Goal>) =>
    change(goalId, (row) =>
      Object.entries(fields).every(([key, value]) => row.goal[key as keyof Goal] === value)
        ? null
        : { ...row, goal: { ...row.goal, ...fields } },
    );

  const end = Effect.fnUntraced(function* (
    goalId: string,
    status: "reached" | "stopped",
    stopReason: GoalStopReason | null,
    fields: Partial<Goal> = {},
  ) {
    const endedAt = yield* GoalStore.nowIso;
    return yield* change(goalId, (row) => ({
      ...row,
      send: null,
      timeUp: false,
      goal: { ...row.goal, ...fields, status, stopReason, held: false, needsYou: false, endedAt },
    }));
  });

  const cwdOf = Effect.fnUntraced(function* (
    projectId: ProjectId,
    thread: OrchestrationV2ThreadShell | null,
  ) {
    if (thread?.worktreePath != null) return thread.worktreePath;
    const project = Option.getOrUndefined(yield* projects.getById(projectId));
    return project?.workspaceRoot;
  });
  const treeOf = (cwd: string) =>
    goalGit.treeOf(cwd).pipe(Effect.orElseSucceed((): string | null => null));

  const gitText = (cwd: string, args: ReadonlyArray<string>) =>
    git.execute({ operation: "goals.read", cwd, args, maxOutputBytes: 1024 * 1024 }).pipe(
      Effect.map(({ stdout }) => stdout),
      Effect.orElseSucceed(() => ""),
    );
  const changedFiles = Effect.fnUntraced(function* (
    cwd: string,
    base: string,
    tree: string,
    filter: ReadonlyArray<string> = [],
  ) {
    const names = yield* gitText(cwd, [
      "diff",
      "--name-only",
      "-z",
      "--no-ext-diff",
      "--no-renames",
      ...filter,
      base,
      tree,
      "--",
    ]);
    return names.split("\0").filter(Boolean);
  });
  const readScripts = Schema.decodeUnknownOption(
    Schema.fromJsonString(Schema.Struct({ scripts: Schema.optional(Schema.Json) })),
  );
  /** A package.json counts only when its scripts changed. */
  const testEdits = Effect.fnUntraced(function* (
    cwd: string,
    base: string,
    tree: string,
    files: ReadonlyArray<string>,
    goal: Goal,
  ) {
    const added = new Set(yield* changedFiles(cwd, base, tree, ["--diff-filter=A"]));
    const edited = editedTestFiles(files, goal.checks, added);
    return yield* Effect.filter(edited.slice(0, 200), (file) =>
      /(?:^|\/)package\.json$/u.test(file)
        ? Effect.map(
            Effect.all([
              gitText(cwd, ["show", `${base}:${file}`]),
              gitText(cwd, ["show", `${tree}:${file}`]),
            ]),
            ([before, after]) =>
              JSON.stringify(Option.getOrUndefined(readScripts(before))?.scripts) !==
              JSON.stringify(Option.getOrUndefined(readScripts(after))?.scripts),
          )
        : Effect.succeed(true),
    );
  });

  const runOf = Effect.fnUntraced(function* (threadId: ThreadId, runId: RunId) {
    const { runs } = yield* threads.getThreadRecords(threadId, ["runs"], { runIds: [runId] });
    return runs.find(({ id }) => id === runId);
  });
  const isOwnMessage = (goalId: string, run: OrchestrationV2Run | undefined) =>
    run?.userMessageId?.startsWith(`goal:${goalId}:`) === true;
  const queuedRuns = Effect.fnUntraced(function* (threadId: ThreadId) {
    const { runs } = yield* threads.getThreadRecords(threadId, ["runs"], {
      runStatuses: ["queued"],
    });
    return runs.filter(({ status }) => status === "queued");
  });
  /** A message can have been sent for the same turn and then taken back. */
  const newMessageId = Effect.fnUntraced(function* (id: string) {
    return (yield* threads.hasAcceptedReceipt(CommandId.make(id)))
      ? `${id}:${yield* random.uuidV4()}`
      : id;
  });
  /** What the provider reported for one run. Null when it reported nothing. */
  const tokensOf = Effect.fnUntraced(function* (run: OrchestrationV2Run) {
    const { attempts } = yield* threads.getThreadRecords(run.threadId, ["attempts"], {
      runIds: [run.id],
    });
    const attemptIds = attempts.filter(({ runId }) => runId === run.id).map(({ id }) => id);
    if (attemptIds.length === 0) return null;
    const { providerTurns } = yield* threads.getThreadRecords(run.threadId, ["providerTurns"], {
      providerTurnAttemptIds: attemptIds,
    });
    let total: number | null = null;
    for (const { turnTokenUsage: usage } of providerTurns) {
      if (usage?.inputTokens === undefined && usage?.outputTokens === undefined) continue;
      total = (total ?? 0) + (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
    }
    return total;
  });

  const seenTokens = (goalId: string, runId: RunId) => {
    const counted = requests.get(goalId);
    return counted?.runId === runId
      ? [...counted.sizes.values()].reduce((total, size) => total + size, 0)
      : 0;
  };

  /** A lower bound, because agents report the whole turn only at its end. */
  const tokensSoFar = Effect.fnUntraced(function* (
    goalId: string,
    runId: RunId,
    threadId: ThreadId,
  ) {
    const { attempts } = yield* threads.getThreadRecords(threadId, ["attempts"], {
      runIds: [runId],
    });
    const ids = attempts.filter((attempt) => attempt.runId === runId).map(({ id }) => id);
    if (ids.length === 0) return 0;
    const { providerTurns } = yield* threads.getThreadRecords(threadId, ["providerTurns"], {
      providerTurnAttemptIds: ids,
    });
    const known = requests.get(goalId);
    const sizes = known?.runId === runId ? known.sizes : new Map<string, number>();
    requests.set(goalId, { runId, sizes });
    for (const { id, tokenUsage } of providerTurns) {
      if (tokenUsage?.inputTokens === undefined) continue;
      const request = `${id}:${tokenUsage.inputTokens}`;
      const size = tokenUsage.inputTokens + (tokenUsage.outputTokens ?? 0);
      sizes.set(request, Math.max(size, sizes.get(request) ?? 0));
    }
    return seenTokens(goalId, runId);
  });

  const readyAgents = Effect.fnUntraced(function* (
    from: ModelSelection,
    modes: Pick<OrchestrationV2ThreadShell, "runtimeMode" | "interactionMode">,
  ) {
    const now = yield* Clock.currentTimeMillis;
    return limitContinuationChoices(yield* providers.getProviders, from.instanceId, now, modes);
  });

  const reviewerScope = (goalId: string, run: OrchestrationV2Run) =>
    ({
      environmentId: hereId,
      capabilities: new Set(["orchestration"] as const),
      issuedAt: 0,
      requestNamespace: `goal:${goalId}`,
      thread: {
        threadId: run.threadId,
        providerSessionId: `goal:${goalId}`,
        providerInstanceId: run.providerInstanceId,
      },
      client: undefined,
    }) satisfies McpInvocationScope;

  /** An ended worker would wake the chat, and its agent would go on without the goal. */
  const stopWorkers = Effect.fnUntraced(function* (goal: Goal) {
    const scope: McpInvocationScope = {
      environmentId: hereId,
      capabilities: new Set(["orchestration"]),
      issuedAt: 0,
      requestNamespace: "goals",
      thread: undefined,
      client: undefined,
    };
    yield* Effect.forEach(
      yield* store.openWorkersOf(goal),
      (workerId) =>
        swarms
          .stop(scope, { workerId })
          .pipe(
            Effect.catch((error) =>
              Effect.logWarning("A goal's worker could not be stopped", { workerId, error }),
            ),
          ),
      { discard: true },
    );
  });

  /** Nobody answers for a reviewer: whatever it asks for goes beyond reading. */
  const refuseRequests = Effect.fnUntraced(function* (childThreadId: ThreadId) {
    const request = (yield* threads.getThreadShell(childThreadId))?.pendingRuntimeRequest;
    if (request == null) return;
    const commandId = CommandId.make(`goal-review-refuse:${request.id}`);
    yield* threads.dispatch(
      request.kind === "user_input"
        ? {
            type: "thread.user-input.dismiss",
            commandId,
            threadId: childThreadId,
            requestId: request.id,
          }
        : {
            type: "runtime-request.respond",
            commandId,
            threadId: childThreadId,
            requestId: request.id,
            decision: "decline",
            createdBy: "system",
            creationSource: "server",
          },
    );
  });

  const askReviewer = Effect.fn("Goals.askReviewer")(function* (
    row: Stored,
    run: OrchestrationV2Run,
    reviewer: { readonly selection: ModelSelection; readonly sameModel: boolean },
    task: string,
  ): Effect.fn.Return<GoalReview, never> {
    const { goalId } = row.goal;
    const scope = reviewerScope(goalId, run);
    const agent = agentName(reviewer.selection);
    // The same run can be reviewed again after a pause or an edit.
    const reviewId = yield* random.uuidV4();
    let taskId: NodeId | null = null;
    const unknown = (text: string, threadId: ThreadId | null = null): GoalReview => ({
      verdict: "unknown",
      text,
      agent,
      threadId,
    });
    return yield* Effect.gen(function* () {
      const started = yield* Clock.currentTimeMillis;
      const asked = yield* orchestrator.delegateTask(scope, {
        task,
        title: "Check the goal",
        target: {
          providerInstanceId: reviewer.selection.instanceId,
          model: reviewer.selection.model,
        },
        isolation: "shared",
        runtimeMode: "approval-required",
        clientRequestId: `review-${reviewId}`,
        quiet: true,
        afterParentRun: true,
      });
      taskId = asked.taskId;
      const threadId = asked.childThreadId;
      if (threadId === null) return unknown("The reviewer did not start.");
      while (true) {
        const look = yield* orchestrator.peekTask(scope, asked.taskId);
        if (look.workState === "result_available") {
          const verdict = readVerdict(look.latestTerminalSummary ?? look.summary ?? "");
          if (look.latestTerminalStatus !== "completed" || verdict === null) {
            return unknown(
              look.latestTerminalStatus === "completed"
                ? "The reviewer gave no clear answer."
                : "The reviewer did not finish.",
              threadId,
            );
          }
          taskId = null;
          return {
            ...verdict,
            agent,
            threadId,
            ...(reviewer.sameModel ? { sameModel: true as const } : {}),
          };
        }
        if ((yield* Clock.currentTimeMillis) - started > REVIEW_LIMIT_MS) {
          return unknown("The reviewer took too long.", threadId);
        }
        yield* refuseRequests(threadId);
        yield* Effect.sleep(REVIEW_LOOK);
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("A goal's reviewer failed", { goalId, cause }).pipe(
          Effect.as(unknown("The reviewer could not start.")),
        ),
      ),
      Effect.ensuring(
        Effect.suspend(() =>
          taskId === null
            ? Effect.void
            : orchestrator
                .cancelTask(scope, { taskId, clientRequestId: `cancel-${reviewId}` })
                .pipe(Effect.ignore),
        ),
      ),
    );
  });

  /** Another agent if one is ready, else another model, else the same one in a new chat. */
  const reviewersFor = Effect.fnUntraced(function* (
    run: OrchestrationV2Run,
    limited: Stored["limited"],
  ) {
    const now = yield* Clock.currentTimeMillis;
    const out = new Set(
      limited.flatMap(({ instanceId, until }) => (until > now ? [instanceId] : [])),
    );
    const others = yield* readyAgents(run.modelSelection, {
      runtimeMode: "approval-required",
      interactionMode: "default",
    });
    const own = (yield* providers.getProviders).find(
      ({ instanceId }) => instanceId === run.modelSelection.instanceId,
    );
    const hidden =
      (yield* settings.getSettings).providerModelPreferences?.[run.modelSelection.instanceId]
        ?.hiddenModels ?? [];
    const otherModel = own?.models.find(
      (model) =>
        model.slug !== run.modelSelection.model &&
        !model.isCustom &&
        model.isLegacy !== true &&
        !hidden.includes(model.slug),
    );
    return [
      ...others
        .filter(({ instanceId }) => !out.has(instanceId))
        .map((selection) => ({ selection, sameModel: false })),
      ...(otherModel === undefined
        ? []
        : [
            {
              selection: { instanceId: run.modelSelection.instanceId, model: otherModel.slug },
              sameModel: false,
            },
          ]),
      { selection: run.modelSelection, sameModel: true },
    ].slice(0, 2);
  });

  const send = Effect.fn("Goals.send")(function* (row: Stored) {
    const { goal, send: message } = row;
    if (message === null) return;
    if (
      message.continuesRunId !== undefined &&
      !(yield* threads.hasAcceptedReceipt(CommandId.make(message.id))) &&
      (yield* threads.getThreadShell(goal.threadId))?.latestRunId !== message.continuesRunId
    ) {
      // Someone else went on after the limit.
      yield* change(goal.goalId, (current) => ({ ...current, send: null }));
      again.add(goal.goalId);
      return;
    }
    yield* Effect.uninterruptible(
      Effect.gen(function* () {
        const commandId = CommandId.make(message.id);
        if (!(yield* threads.hasAcceptedReceipt(commandId))) {
          yield* threads.dispatch({
            type: "message.dispatch",
            commandId,
            messageId: MessageId.make(message.id),
            threadId: goal.threadId,
            text: message.text,
            attachments: [],
            ...(message.modelSelection === undefined
              ? {}
              : { modelSelection: message.modelSelection }),
            ...(message.continuesRunId === undefined
              ? {}
              : { manualContinuationOfRunId: message.continuesRunId }),
            dispatchMode: {
              type:
                message.continuesRunId === undefined ? "queue_after_active" : "start_immediately",
            },
            createdBy: "agent",
            creationSource: "server",
          });
        }
        yield* change(goal.goalId, (current) => ({
          ...current,
          send: null,
          goal: { ...current.goal, status: "working" },
        }));
      }),
    );
  });

  /** Looks at the goal once and does the next thing it needs. */
  const advance = Effect.fn("Goals.advance")(function* (goalId: string) {
    let row = yield* store.get(goalId);
    if (row === undefined || isGoalOver(row.goal.status) || row.goal.status === "paused") return;
    const { threadId } = row.goal;
    const shell = yield* threads.getThreadShell(threadId);
    if (shell === null || shell.deletedAt !== null || shell.archivedAt !== null) {
      yield* end(goalId, "stopped", "chat-closed");
      return;
    }
    if (row.send !== null) return yield* send(row);
    const now = yield* Clock.currentTimeMillis;
    const needsYou = shell.pendingRuntimeRequest !== null;
    if (shell.activeRunId !== null) {
      const used =
        row.goal.limits.tokens === undefined
          ? 0
          : yield* tokensSoFar(goalId, shell.activeRunId, threadId);
      const limited = usedUpLimit(
        { ...row, goal: { ...row.goal, tokens: (row.goal.tokens ?? 0) + used } },
        now,
      );
      row = (yield* changeGoal(goalId, { status: "working", needsYou, held: false })) ?? row;
      if ((limited === "time" || limited === "tokens") && !needsYou && !row.timeUp) {
        yield* change(goalId, (current) => ({ ...current, timeUp: true }));
        yield* threads.dispatch({
          type: "run.interrupt",
          commandId: CommandId.make(`goal-time:${goalId}:${shell.activeRunId}`),
          threadId,
          runId: shell.activeRunId,
          reason: limited === "time" ? TIME_UP : TOKENS_UP,
        });
      }
      return;
    }
    if (needsYou) {
      yield* changeGoal(goalId, { status: "working", needsYou, held: false });
      return;
    }
    if (yield* store.hasOpenWorkers(threadId)) {
      workersSeen.set(threadId, now);
      yield* changeGoal(goalId, { status: "working", needsYou: false });
      if (usedUpLimit(row, now) === "time") {
        yield* stopWorkers(row.goal);
        yield* end(goalId, "stopped", "time");
      }
      return;
    }
    if (now - (workersSeen.get(threadId) ?? -Infinity) < WORKERS_SETTLE_MS) return;
    workersSeen.delete(threadId);
    const isWaiting = (yield* queuedRuns(threadId)).some(
      (run) => run.waitsForUpdate === true || isOwnMessage(goalId, run),
    );
    if (isWaiting) {
      yield* changeGoal(goalId, { held: true });
      return;
    }
    if ((shell.pendingBackgroundTasks?.length ?? 0) > 0 && usedUpLimit(row, now) !== "time") {
      yield* changeGoal(goalId, { status: "working", needsYou: false });
      return;
    }
    if (shell.latestRunId === null) return;
    const run = yield* runOf(threadId, shell.latestRunId);
    if (run === undefined || !isTerminal(run)) return;
    const fresh = run.id !== row.checkedRunId;
    const usageLimited = run.status === "failed" && shell.lastErrorClass === "usage_limit";
    if (usageLimited) {
      const atLimit = resolveAtUsageLimit(yield* settings.getSettings);
      const resetAt = Date.parse(shell.usageLimitResetAt ?? "");
      // Fox's own wait or switch comes first; the goal goes on when neither happened.
      const until = Number.isNaN(resetAt)
        ? DateTime.toEpochMillis(run.completedAt!) + LIMIT_GRACE_MS
        : resetAt + (atLimit === "ask" ? 0 : LIMIT_GRACE_MS);
      if (atLimit !== "continue" && row.goal.otherAgent) {
        const tried = new Set(row.agents);
        const next = (yield* readyAgents(run.modelSelection, shell)).find(
          (selection) => !tried.has(selection.instanceId),
        );
        if (next !== undefined) {
          const message = {
            id: yield* newMessageId(`goal:${goalId}:limit:${run.id}`),
            text: continuePrompt({
              goal: row.goal,
              results: row.goal.results,
              objection: null,
              failure: null,
              approach: "continue",
              changed: [],
            }),
            modelSelection: next,
            continuesRunId: run.id,
          };
          row = yield* change(goalId, (current) => ({
            ...current,
            agents: [...current.agents, run.modelSelection.instanceId],
            limited: [...current.limited, { instanceId: run.modelSelection.instanceId, until }],
            checkedRunId: run.id,
            send: message,
          }));
          if (row !== undefined) yield* send(row);
          return;
        }
      }
      if (now < until) {
        yield* changeGoal(goalId, { status: "limited", needsYou: false });
        return;
      }
    }
    if (!fresh && row.goal.status === "working") return;
    if (
      ((run.status === "interrupted" && run.cutByRestart !== true) ||
        // A restart that closed the turn's question marks it failed, so the person hears of it.
        ((run.status === "cancelled" || (run.status === "failed" && run.cutByRestart === true)) &&
          isOwnMessage(goalId, run))) &&
      !row.timeUp &&
      row.countedRunId !== run.id
    ) {
      yield* change(goalId, (current) => ({
        ...current,
        countedRunId: run.id,
        goal: {
          ...current.goal,
          status: "paused",
          pauseReason: run.cutByRestart === true ? "restart" : "turn-stopped",
          needsYou: false,
          held: false,
        },
      }));
      return;
    }
    if (!(yield* policy.shouldRunHostWork)) {
      yield* changeGoal(goalId, { held: true, needsYou: false });
      return;
    }

    if (row.countedRunId !== run.id) {
      const soFar = seenTokens(goalId, run.id);
      requests.delete(goalId);
      const ended = yield* tokensOf(run);
      const tokens = ended === null && soFar === 0 ? null : Math.max(ended ?? 0, soFar);
      row = yield* change(goalId, (current) => ({
        ...current,
        countedRunId: run.id,
        goal: {
          ...current.goal,
          turns: current.goal.turns + 1,
          tokens: tokens === null ? current.goal.tokens : (current.goal.tokens ?? 0) + tokens,
        },
      }));
      if (row === undefined) return;
    }
    const cwd = yield* cwdOf(shell.projectId, shell);
    if (cwd === undefined) {
      yield* end(goalId, "stopped", "chat-closed");
      return;
    }
    const checking = yield* changeGoal(goalId, {
      status: "checking",
      needsYou: false,
      held: false,
    });
    if (checking === undefined) return;
    const { checks } = checking.goal;
    const passedBefore = checking.goal.results.filter(({ status }) => status === "passed");
    const results = yield* Effect.forEach(
      checks,
      Effect.fnUntraced(function* (check) {
        const first = yield* runCheck(cwd, check);
        // Chance or a busy computer, until the second try says otherwise.
        const isDoubtful =
          first.status === "timed-out" ||
          (first.status === "failed" &&
            passedBefore.some((before) => sameChecks([before.check], [check])));
        if (!isDoubtful) return first;
        const second = yield* runCheck(cwd, check);
        return second.status === "passed"
          ? { ...second, output: `Passed on the second try. The first try said:\n${first.output}` }
          : first;
      }),
    ).pipe(Effect.provideContext(context));
    const tree = yield* treeOf(cwd);
    if (checking.base === null && tree !== null) {
      const head = (yield* gitText(cwd, ["rev-parse", "--verify", "HEAD^{tree}"])).trim();
      if (head !== "") yield* change(goalId, (current) => ({ ...current, base: head }));
    }
    const base = (yield* store.get(goalId))?.base ?? null;
    const files = base === null || tree === null ? [] : yield* changedFiles(cwd, base, tree);
    const editedTests =
      base === null || tree === null ? [] : yield* testEdits(cwd, base, tree, files, checking.goal);
    const easier =
      base === null || tree === null || editedTests.length === 0
        ? []
        : easierTests(
            yield* gitText(cwd, [
              "diff",
              "--no-ext-diff",
              "--no-color",
              "--no-renames",
              "--unified=0",
              "--src-prefix=a/",
              "--dst-prefix=b/",
              base,
              tree,
              "--",
              ...[
                ...editedTests,
                ...editedTestFiles(files, checking.goal.checks)
                  .filter((file) => !editedTests.includes(file))
                  .slice(0, 200),
              ].map((file) => `:(top,literal)${file}`),
            ]),
          );
    /** Someone else went on in the chat or changed the checks, so this look is out of date. */
    const outdated = Effect.fnUntraced(function* () {
      const [currentShell, current] = yield* Effect.all([
        threads.getThreadShell(threadId),
        store.get(goalId),
      ]);
      return (
        current === undefined ||
        !sameChecks(current.goal.checks, checks) ||
        currentShell === null ||
        currentShell.activeRunId !== null ||
        currentShell.latestRunId !== run.id
      );
    });
    if (yield* outdated()) return yield* Effect.sync(() => void again.add(goalId));
    row = yield* change(goalId, (current) => ({
      ...current,
      checkedTree: tree,
      goal: {
        ...current.goal,
        results,
        editedTests,
        easierTests: easier,
        review: null,
        changedSince: false,
      },
    }));
    if (row === undefined) return;

    const failed = results.filter(({ status }) => status !== "passed");
    let review: GoalReview | null = null;
    if (failed.length === 0) {
      row = (yield* changeGoal(goalId, { status: "reviewing" })) ?? row;
      const task = reviewPrompt({ goal: row.goal, results, base, changed: files });
      for (const reviewer of yield* reviewersFor(run, row.limited)) {
        review = yield* askReviewer(row, run, reviewer, task);
        if (review.verdict !== "unknown") break;
      }
      if (yield* outdated()) return yield* Effect.sync(() => void again.add(goalId));
      if (review !== null && review.verdict !== "unknown" && (yield* treeOf(cwd)) !== tree) {
        review = { ...review, verdict: "unknown", text: "Files changed during the review." };
      }
    }
    const objection = review?.verdict === "not-reached" ? review.text : null;
    const missing = [...missingFrom(results), ...(objection === null ? [] : [objection])];
    const agent = agentName(run.modelSelection);
    const note = Effect.fnUntraced(function* (
      next: "continue" | "other-approach" | "other-agent" | "reached" | "stopped",
    ) {
      yield* store.addTurn(goalId, {
        turn: row!.goal.turns,
        at: yield* GoalStore.nowIso,
        agent,
        passed: results.length - failed.length,
        checks: results.length,
        missing,
        runId: run.id,
        results: results.map(({ check, status, exitCode }) => ({
          name: checkName(check),
          passed: status === "passed",
          exitCode,
        })),
        next,
      });
    });
    const stop = Effect.fnUntraced(function* (reason: GoalStopReason) {
      yield* note("stopped");
      yield* change(goalId, (current) => ({ ...current, checkedRunId: run.id }));
      yield* end(goalId, "stopped", reason, { missing, review });
    });

    if (failed.length === 0 && objection === null) {
      if (review?.verdict !== "reached" && results.length === 0) return yield* stop("no-reviewer");
      yield* note("reached");
      yield* change(goalId, (current) => ({ ...current, checkedRunId: run.id }));
      yield* end(goalId, "reached", null, { missing: [], review });
      return;
    }

    const usedUp = usedUpLimit(row, yield* Clock.currentTimeMillis) ?? (row.timeUp ? "time" : null);
    if (usedUp !== null) return yield* stop(usedUp);
    const failure =
      run.status === "failed" ? (shell.lastError ?? "The provider gave no reason.") : null;
    const failures = failure === null ? 0 : row.failures + 1;
    if (failures >= 3) return yield* stop("agent-failed");

    const signature =
      failed.length > 0 ? failureSignature(results) : `review:${tree ?? `turn-${row.goal.turns}`}`;
    const stalls = row.seen.includes(signature) ? row.stalls + 1 : 0;
    if (stalls >= 3) return yield* stop("no-progress");
    let approach: Approach = "continue";
    let modelSelection: ModelSelection | undefined;
    if (stalls === 2) {
      approach = "other-approach";
      if (row.goal.otherAgent) {
        const tried = new Set(row.agents);
        modelSelection = (yield* readyAgents(run.modelSelection, shell)).find(
          (selection) => !tried.has(selection.instanceId),
        );
        if (modelSelection !== undefined) approach = "other-agent";
      }
    }
    yield* note(approach);
    const text = continuePrompt({
      goal: row.goal,
      results,
      objection,
      failure,
      approach,
      changed: files,
    });
    const id = yield* newMessageId(`goal:${goalId}:${row.goal.turns}:${run.id}`);
    row = yield* change(goalId, (current) => ({
      ...current,
      checkedRunId: run.id,
      seen: [...current.seen.filter((entry) => entry !== signature), signature].slice(-50),
      stalls,
      failures,
      agents:
        modelSelection === undefined
          ? current.agents
          : [...current.agents, run.modelSelection.instanceId],
      goal: { ...current.goal, missing, review },
      send: { id, text, ...(modelSelection === undefined ? {} : { modelSelection }) },
    }));
    if (row !== undefined) yield* send(row);
  });

  const kick = (goalId: string): Effect.Effect<void> =>
    Effect.suspend(() => {
      if (jobs.has(goalId)) {
        again.add(goalId);
        return Effect.void;
      }
      again.delete(goalId);
      return advance(goalId).pipe(
        Effect.tap(() => Effect.sync(() => void troubles.delete(goalId))),
        Effect.catchCause(
          Effect.fnUntraced(function* (cause) {
            if (Cause.hasInterruptsOnly(cause)) return;
            const trouble = troubleAfter(troubles.get(goalId), yield* Clock.currentTimeMillis);
            troubles.set(goalId, trouble);
            yield* Effect.logWarning("A goal could not go on", { goalId, cause });
            if (!trouble.lasting) return;
            troubles.delete(goalId);
            yield* end(goalId, "stopped", "agent-failed", {
              missing: ["Fox could not send the next message to this chat."],
            }).pipe(Effect.ignore);
          }),
        ),
        Effect.ensuring(Effect.sync(() => void jobs.delete(goalId))),
        Effect.andThen(Effect.suspend(() => (again.has(goalId) ? kick(goalId) : Effect.void))),
        Effect.forkIn(layerScope, { startImmediately: false }),
        Effect.tap((fiber) =>
          Effect.sync(() => {
            if (fiber.pollUnsafe() === undefined) jobs.set(goalId, fiber);
          }),
        ),
        Effect.asVoid,
      );
    });
  const halt = Effect.fnUntraced(function* (goalId: string) {
    again.delete(goalId);
    const job = jobs.get(goalId);
    if (job !== undefined) yield* Fiber.interrupt(job);
    jobs.delete(goalId);
  });

  const follow = Effect.fnUntraced(function* (event: OrchestrationV2DomainEvent) {
    const goalId = watched.get(event.threadId);
    if (goalId === undefined) return;
    if (
      event.type === "run.updated" ||
      event.type === "run.created" ||
      event.type === "runtime-request.updated" ||
      event.type === "thread.archived" ||
      event.type === "thread.deleted"
    ) {
      yield* kick(goalId);
    }
  });

  /** What waits in the queue belongs to the goal as it was. */
  const takeBackMessages = Effect.fnUntraced(function* (goal: Goal) {
    for (const run of yield* queuedRuns(goal.threadId)) {
      if (!isOwnMessage(goal.goalId, run)) continue;
      const counted = (yield* store.get(goal.goalId))?.countedRunId ?? null;
      // A message that never ran is no turn, and Fox took it back, not the person.
      yield* change(goal.goalId, (current) => ({ ...current, countedRunId: run.id }));
      yield* threads
        .dispatch({
          type: "queued-run.cancel",
          commandId: CommandId.make(`goal-take-back:${run.id}`),
          threadId: goal.threadId,
          runId: run.id,
        })
        .pipe(
          Effect.catch((error) =>
            Effect.logDebug("A goal's message had started already", { runId: run.id, error }).pipe(
              Effect.andThen(
                change(goal.goalId, (current) => ({ ...current, countedRunId: counted })),
              ),
            ),
          ),
        );
    }
  });

  const requireGoal = Effect.fnUntraced(function* (goalId: string) {
    const row = yield* store.get(goalId);
    if (row === undefined) return yield* refuse("This goal was not found.");
    return row;
  });

  const propose: Goals["Service"]["propose"] = Effect.fn("Goals.propose")(function* (input) {
    return yield* saved(
      Effect.gen(function* () {
        const shell =
          input.threadId === undefined ? null : yield* threads.getThreadShell(input.threadId);
        const cwd = yield* cwdOf(input.projectId, shell);
        if (cwd === undefined) return yield* refuse("The project was not found.");
        const found = yield* proposeChecks(cwd).pipe(Effect.provideContext(context));
        const known = new Set(found.map(({ check }) => JSON.stringify(check)));
        const last = (yield* store.lastChecks(input.projectId)).filter(
          (check) => !known.has(JSON.stringify(check)),
        );
        return {
          checks: [...found, ...last.map((check) => ({ check, kind: "last" as const }))].slice(
            0,
            12,
          ),
        };
      }),
    );
  });

  /** The chat gets a copy of its own; the project folder may hold other files. */
  const takeBaseOfCopy = Effect.fnUntraced(function* ({ goalId, threadId }: Goal) {
    yield* setup.awaitWorkspaceRelease(threadId);
    const copy = (yield* threads.getThreadShell(threadId))?.worktreePath;
    if (copy == null) return;
    const base = yield* treeOf(copy);
    yield* change(goalId, (current) => (current.base === null ? { ...current, base } : null));
  });

  const start: Goals["Service"]["start"] = Effect.fn("Goals.start")(function* (input) {
    return yield* saved(
      Effect.gen(function* () {
        const shell = yield* threads.getThreadShell(input.threadId);
        if (shell === null || shell.deletedAt !== null || shell.archivedAt !== null) {
          return yield* refuse("This chat was not found.");
        }
        if ((yield* bots.of(shell)) !== null) {
          return yield* refuse("This chat belongs to a Bot. Give a goal to a chat of your own.");
        }
        const [current] = yield* store.ofThread(input.threadId);
        if (current !== undefined && !isGoalOver(current.goal.status)) {
          return yield* refuse("This chat already has a goal. Stop it or edit it first.");
        }
        const preparing =
          shell.worktreePath === null && (yield* setup.workspaceIsHeld(input.threadId));
        const cwd = preparing ? undefined : yield* cwdOf(shell.projectId, shell);
        const base = cwd === undefined ? null : yield* treeOf(cwd);
        const at = yield* GoalStore.nowIso;
        const now = yield* Clock.currentTimeMillis;
        const goal: Goal = clocked(
          {
            goalId: `goal-${yield* random.uuidV4()}`,
            threadId: input.threadId,
            projectId: shell.projectId,
            text: input.text,
            checks: input.checks,
            limits: input.limits,
            otherAgent: input.otherAgent,
            status: "working",
            stopReason: null,
            missing: [],
            needsYou: false,
            held: false,
            turns: 0,
            tokens: null,
            workedMs: 0,
            workingSince: null,
            results: [],
            changedSince: false,
            review: null,
            editedTests: [],
            createdAt: at,
            updatedAt: at,
            endedAt: null,
          },
          now,
        );
        yield* store.add({
          goal,
          base,
          checkedTree: null,
          checkedRunId: null,
          countedRunId: null,
          seen: [],
          stalls: 0,
          failures: 0,
          agents: [],
          limited: [],
          from: { turns: 0, workedMs: 0, tokens: 0 },
          timeUp: false,
          send: null,
        });
        watched.set(goal.threadId, goal.goalId);
        yield* announce;
        if (preparing) {
          yield* takeBaseOfCopy(goal).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("A goal's first files could not be read", { cause }),
            ),
            Effect.forkIn(layerScope),
          );
        }
        yield* kick(goal.goalId);
        yield* Queue.offer(looks, undefined);
        return goal;
      }),
    );
  });

  const act: Goals["Service"]["act"] = Effect.fn("Goals.act")(function* ({ goalId, action }) {
    return yield* saved(
      Effect.gen(function* () {
        const { goal } = yield* requireGoal(goalId);
        const over = isGoalOver(goal.status);
        if (action.type === "dismiss") {
          if (!over) return yield* refuse("Stop the goal first.");
          yield* store.dismiss(goalId);
          yield* announce;
          return goal;
        }
        if (action.type === "recheck") {
          if (!over) return yield* refuse("The goal is still open.");
          const row = yield* changeGoal(goalId, { rechecking: true });
          yield* recheck(goalId).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("The checks could not run again", { goalId, cause }),
            ),
            Effect.ensuring(changeGoal(goalId, { rechecking: false }).pipe(Effect.ignore)),
            Effect.forkIn(layerScope),
          );
          return row?.goal ?? goal;
        }
        if (action.type !== "resume" && action.type !== "edit" && over) {
          return yield* refuse("This goal has ended.");
        }
        if (action.type === "resume" && goal.status === "reached") {
          return yield* refuse("This goal is reached.");
        }
        if (action.type === "resume" && over) {
          const [shown] = yield* store.ofThread(goal.threadId);
          if (shown?.goal.goalId !== goalId) {
            return yield* refuse("This chat has another goal now.");
          }
        }
        yield* halt(goalId);
        if (action.type === "pause" || action.type === "stop") {
          const shell = yield* threads.getThreadShell(goal.threadId);
          const row = yield* action.type === "pause"
            ? change(goalId, (current) => {
                const { pauseReason: _, ...goal } = current.goal;
                return {
                  ...current,
                  countedRunId: shell?.activeRunId ?? current.countedRunId,
                  goal: { ...goal, status: "paused", needsYou: false, held: false },
                };
              })
            : end(goalId, "stopped", "person");
          yield* takeBackMessages(goal);
          const activeRunId = (yield* threads.getThreadShell(goal.threadId))?.activeRunId ?? null;
          const interrupts =
            activeRunId !== null &&
            (activeRunId === shell?.activeRunId ||
              isOwnMessage(goalId, yield* runOf(goal.threadId, activeRunId)));
          if (interrupts && action.type === "pause") {
            yield* change(goalId, (current) => ({ ...current, countedRunId: activeRunId }));
          }
          const interrupt = !interrupts
            ? Effect.void
            : threads.dispatch({
                type: "run.interrupt",
                commandId: CommandId.make(`goal-${action.type}:${goalId}:${activeRunId}`),
                threadId: goal.threadId,
                runId: activeRunId,
                reason: action.type === "pause" ? GOAL_PAUSED : GOAL_STOPPED,
              });
          const [, interrupted] = yield* Effect.all([stopWorkers(goal), Effect.exit(interrupt)], {
            concurrency: "unbounded",
          });
          if (
            Exit.isFailure(interrupted) &&
            (yield* threads.getThreadShell(goal.threadId))?.activeRunId === activeRunId
          ) {
            return yield* Effect.failCause(interrupted.cause);
          }
          return row?.goal ?? goal;
        }
        if (action.type === "edit" && !over) yield* takeBackMessages(goal);
        const row = yield* change(goalId, (current) => {
          const edited =
            action.type === "edit"
              ? {
                  text: action.text,
                  checks: action.checks,
                  limits: action.limits,
                  otherAgent: action.otherAgent,
                }
              : {};
          const next = { ...current.goal, ...edited };
          const same = sameChecks(next.checks, current.goal.checks);
          if (action.type === "edit" && over) return { ...current, goal: next };
          const restarts = action.type === "resume" && over;
          return {
            ...current,
            checkedRunId: null,
            seen: restarts || !same ? [] : current.seen,
            stalls: 0,
            failures: 0,
            timeUp: false,
            from: restarts
              ? {
                  turns: next.turns,
                  workedMs: next.workedMs,
                  tokens: next.tokens ?? 0,
                }
              : current.from,
            goal: {
              ...next,
              results: same ? next.results : [],
              ...(action.type === "resume"
                ? { status: "working" as const, stopReason: null, endedAt: null }
                : {}),
            },
          };
        });
        yield* kick(goalId);
        yield* Queue.offer(looks, undefined);
        return row?.goal ?? goal;
      }),
    );
  });

  const list: Goals["Service"]["list"] = Effect.fn("Goals.list")(function* (threadId) {
    return yield* saved(
      Effect.gen(function* () {
        if (threadId === undefined) {
          const rows = yield* store.recent;
          return { goals: rows.map(({ goal }) => goal), turns: [] };
        }
        const rows = yield* store.ofThread(threadId);
        const [shown] = rows;
        return {
          goals: rows.map(({ goal }) => goal),
          turns: shown === undefined ? [] : yield* store.turns(shown.goal.goalId),
          filesChanged: filesSeen.get(threadId)?.filesChanged ?? null,
          files: filesSeen.get(threadId)?.files ?? null,
        };
      }),
    );
  });

  const recheck = Effect.fn("Goals.recheck")(function* (goalId: string) {
    const { goal } = yield* requireGoal(goalId);
    const shell = yield* threads.getThreadShell(goal.threadId);
    const cwd = shell === null ? undefined : yield* cwdOf(shell.projectId, shell);
    if (cwd === undefined) return;
    const before = yield* treeOf(cwd);
    const results = yield* Effect.forEach(goal.checks, (check) => runCheck(cwd, check)).pipe(
      Effect.provideContext(context),
    );
    const tree = yield* treeOf(cwd);
    const missing = missingFrom(results);
    yield* change(goalId, (current) => {
      if (!isGoalOver(current.goal.status)) return null;
      const broken = missing.length > 0 && current.goal.status === "reached";
      const mended = missing.length === 0 && current.goal.stopReason === "changed";
      const { review } = current.goal;
      const failedBefore = new Set(missingFrom(current.goal.results));
      return {
        ...current,
        checkedTree: tree,
        goal: {
          ...current.goal,
          results,
          changedSince: before !== tree,
          review:
            review === null || tree === current.checkedTree
              ? review
              : { ...review, outdated: true as const },
          missing: [...missing, ...current.goal.missing.filter((what) => !failedBefore.has(what))],
          ...(broken ? { status: "stopped" as const, stopReason: "changed" as const } : {}),
          ...(mended ? { status: "reached" as const, stopReason: null } : {}),
        },
      };
    });
  });

  const lookAtFiles: Goals["Service"]["lookAtFiles"] = Effect.fn("Goals.lookAtFiles")(
    function* (threadId) {
      const shell = yield* threads.getThreadShell(threadId);
      if (shell === null || shell.activeRunId !== null) return;
      const cwd = yield* cwdOf(shell.projectId, shell);
      if (cwd === undefined) return;
      const print = yield* fileState.fingerprint(cwd);
      const [shown] = yield* store.ofThread(threadId);
      const key = `${print}\n${shell.latestRunId}\n${shown?.checkedTree}`;
      if (print !== null && filesSeen.get(threadId)?.print === key) return;
      const tree = yield* treeOf(cwd);
      if (tree === null) return;
      const { checkpoints } = yield* threads.getThreadRecords(threadId, ["checkpoints"]);
      const last = checkpoints.findLast(
        ({ runId, status }) => runId !== null && runId === shell.latestRunId && status === "ready",
      );
      const filesChanged =
        last === undefined
          ? null
          : yield* fileState.changedSince(
              cwd,
              last.ref,
              DateTime.toEpochMillis(last.capturedAt),
              tree,
            );
      filesSeen.set(threadId, { print: key, files: tree, filesChanged });
      if (shown !== undefined && shown.checkedTree !== null && shown.goal.results.length > 0) {
        yield* changeGoal(shown.goal.goalId, { changedSince: shown.checkedTree !== tree });
      }
      yield* announce;
    },
    Effect.catchCause((cause) => Effect.logDebug("A chat's files could not be read", { cause })),
  );

  const watch: Goals["Service"]["watch"] = (threadId) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const changes = Stream.fromSubscription(yield* PubSub.subscribe(changed));
        if (threadId !== undefined) {
          const cwd = yield* threads.getThreadShell(threadId).pipe(
            Effect.flatMap((shell) =>
              shell === null ? Effect.undefined : cwdOf(shell.projectId, shell),
            ),
            Effect.orElseSucceed(() => undefined),
          );
          yield* lookAtFiles(threadId).pipe(
            Effect.andThen(
              Effect.gen(function* () {
                yield* Effect.sleep(FILES_LOOK_EVERY);
                if (
                  cwd !== undefined &&
                  (yield* policy.shouldRunScopeWork({ type: "vcs-status", cwd }))
                )
                  yield* lookAtFiles(threadId);
              }).pipe(Effect.forever),
            ),
            Effect.forkScoped,
          );
        }
        return Stream.fromEffect(list(threadId)).pipe(
          Stream.concat(changes.pipe(Stream.mapEffect(() => list(threadId)))),
        );
      }),
    );

  yield* forkParked(
    Stream.runForEach(threads.streamReactorEvents("lifecycle"), (event) =>
      follow(event).pipe(
        Effect.catchCause((cause) => Effect.logWarning("A goal missed an event", { cause })),
      ),
    ).pipe(Effect.catchCause((cause) => Effect.logWarning("Goal events ended", { cause }))),
  );

  // Fox ended while it ran the checks again.
  yield* forkParked(
    Effect.gen(function* () {
      for (const { goal } of yield* store.rechecking) {
        yield* changeGoal(goal.goalId, { rechecking: false });
      }
    }).pipe(Effect.catchCause((cause) => Effect.logWarning("Old checks stay open", { cause }))),
  );

  yield* forkParked(
    Effect.gen(function* () {
      for (const { goal } of yield* store.open) {
        watched.set(goal.threadId, goal.goalId);
        // The clock did not run while Fox was off. Its last save is the last sign of work.
        if (goal.workingSince === null) continue;
        const kept = Math.round(workedMsAt(goal, Date.parse(goal.updatedAt)));
        const now = yield* GoalStore.nowIso;
        yield* change(goal.goalId, (current) => ({
          ...current,
          goal: { ...current.goal, workedMs: kept, workingSince: now },
        }));
      }
      let last = yield* Clock.currentTimeMillis;
      let kept = last;
      while (true) {
        if (watched.size === 0) {
          yield* Queue.take(looks);
          last = yield* Clock.currentTimeMillis;
          kept = last;
        }
        const now = yield* Clock.currentTimeMillis;
        const slept = now - last > SLEPT_MS ? now - last : 0;
        last = now;
        const keep = slept > 0 || now - kept >= 60_000;
        if (keep) kept = now;
        for (const goalId of new Set(watched.values())) {
          if (keep) {
            yield* change(goalId, (row) =>
              row.goal.workingSince === null
                ? null
                : {
                    ...row,
                    goal: {
                      ...row.goal,
                      workedMs: Math.round(
                        Math.max(row.goal.workedMs, workedMsAt(row.goal, now) - slept),
                      ),
                      workingSince: DateTime.formatIso(DateTime.makeUnsafe(now)),
                    },
                  },
            );
          }
          if (!jobs.has(goalId)) yield* kick(goalId);
        }
        yield* Effect.sleep(LOOK_EVERY);
      }
    }).pipe(
      Effect.catchCause((cause) => Effect.logWarning("Goals stopped looking", { cause })),
      Effect.andThen(Effect.sleep(LOOK_EVERY)),
      Effect.forever,
    ),
  );

  return Goals.of({
    propose,
    start,
    act,
    list,
    lookAtFiles,
    watch,
    subscribeChanges: Effect.map(PubSub.subscribe(changed), Stream.fromSubscription),
  });
});

export const layer = Layer.effect(Goals, make).pipe(
  Layer.provide(GoalStore.layer),
  Layer.provide(OrchestratorMcpService.layer),
);
