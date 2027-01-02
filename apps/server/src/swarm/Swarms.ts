import { workerQuestionRequest, workerQuestionText } from "../decisionEngine/requests.ts";
import * as DecisionEngine from "../decisionEngine/DecisionEngine.ts";
import * as Clock from "effect/Clock";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2Subagent,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import {
  OrchestratorMcpFailure,
  OrchestratorMcpTarget,
  type OrchestratorMcpDelegatedTaskStatus,
} from "@t3tools/contracts/orchestratorMcp";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import {
  SWARM_WORKERS_VERSION,
  type RaceAction,
  type RaceActionResult,
  type RaceStart,
  type RaceLeadStatus,
  type RaceView,
  SwarmCapacity,
  SwarmCommitBundle,
  SwarmGitCommit,
  type SwarmListResult,
  type SwarmTask,
  type Swarm,
  type SwarmCounts,
  type SwarmPlace,
  type SwarmSendFailure,
  type SwarmWaitDetail,
  type SwarmWaitReason,
  type SwarmWorker,
} from "@t3tools/contracts/swarm";
import type { SwarmRunOn } from "@t3tools/contracts/settings";
import { commandLine } from "@t3tools/shared/recorded-checks";
import { isSameOrInsideProjectPath } from "@t3tools/shared/path";
import { graphemePrefix } from "@t3tools/shared/graphemes";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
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
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Tool from "effect/ai/Tool";

import * as CollisionGuard from "../fox/CollisionGuardService.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import {
  clientModeCeiling,
  type LeadModel,
  type McpInvocationScope,
} from "../mcp/McpInvocationContext.ts";
import { assertTargetWithinLimits } from "../mcp/threadAccess.ts";
import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import * as PeerBranchTransfer from "../peer/handoff/PeerBranchTransfer.ts";
import * as HandoffGit from "../peer/handoff/HandoffGit.ts";
import * as HttpClient from "effect/http/HttpClient";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadMessageIntake from "../orchestration-v2/ThreadMessageIntake.ts";
import { ThreadLaunchService } from "../orchestration-v2/ThreadLaunchService.ts";
import { WorktreeSetupTracker } from "../project/WorktreeSetupTracker.ts";
import {
  withWorkspaceLease,
  withWorkspaceLeases,
  workspaceLeaseKey,
} from "../workspace/workspaceLease.ts";
import * as Project from "../project/ProjectService.ts";
import { OrchestratorToolkit } from "../mcp/toolkits/orchestrator/tools.ts";
import * as CommandOutputHub from "../orchestration-v2/CommandOutputHub.ts";
import { IdleMessageDelivery, isIdleMessageNotReady } from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { layer as processRunnerLayer } from "../processRunner.ts";
import { FoxWorkspace } from "../project/FoxWorkspace.ts";
import { checkRaceResult, recordedRaceChecks } from "./RaceChecks.ts";
import { FolderPrograms } from "../orchestration-v2/FolderPrograms.ts";
import { ResultHome } from "../home/ResultHome.ts";
import { makeRaceGit, raceFailure } from "./RaceGit.ts";
import { clashWorkers, type RaceMember, visibleClash } from "./raceClashes.ts";
import { suggestRaceWinner } from "./raceComparison.ts";
import { isGoalStop } from "../goals/goalStops.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerConfig from "../config.ts";
import { makeCommitsLeftOut } from "../mcp/WorktreeCommits.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { fileList, missingInCopy, uncommittedFiles } from "../vcs/uncommittedFiles.ts";
import * as LocalFiles from "../git/localFiles.ts";
import { bestPlace } from "./placementRule.ts";
import * as SwarmStore from "./SwarmStore.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import { projectFolders } from "../workspace/WorkspaceFolders.ts";
import * as PairKeys from "../pairing/PairKeys.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";

const WAIT_MAX = "45 seconds";
const MEMORY_RETRY = "15 seconds";
const LAST_LINE_KEPT = 200;
const ACTIVITY_THREADS_KEPT = 512;
const WAIT_RESULT_KEPT = 2_000;
const WAIT_RESULT_OPENING = 400;
/** A computer that is off for longer may stay off, so the lead should know. */
const COMPUTER_WAIT_TOLD_MS = 10 * 60_000;
const TASK_KEPT = 120_000;

const incomingWorkersDisabled = new OrchestratorMcpFailure({
  code: "capability_denied",
  message:
    "On the receiving computer, open Settings → Threads and turn on “Accept workers from paired computers”.",
});
const STOPPED = "Stopped with its group.";
const LEAD_STOPPED = "The chat that asked for it was stopped or closed.";
const anyMachine = EnvironmentId.make("any");
const PeerCapacityTool = Tool.make("t3_swarm", {
  parameters: Schema.Struct({
    action: Schema.Literal("capacity"),
    projectId: ProjectId,
    target: Schema.optional(OrchestratorMcpTarget),
  }),
  success: Schema.Struct({ capacity: SwarmCapacity }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
});
const PeerExportBranch = Tool.make("t3_swarm", {
  parameters: Schema.Struct({
    action: Schema.Literal("export-branch"),
    threadId: ThreadId,
    base: SwarmGitCommit,
  }),
  success: Schema.Struct({ bundle: SwarmCommitBundle }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
});

export interface WorkerResult {
  readonly workerId: string;
  readonly text: string;
  readonly cut: boolean;
}

export interface SwarmsShape {
  /** Queues the tasks, then starts what fits. Returns the group with only these workers. */
  readonly start: (
    scope: McpInvocationScope,
    input: {
      readonly leadThreadId: ThreadId;
      readonly tasks: ReadonlyArray<SwarmTask>;
      readonly title?: string | undefined;
      /** The person started the group, not an agent. */
      readonly startedByUser?: boolean;
      readonly race?: {
        readonly base: string;
        readonly agents: RaceStart["agents"];
        readonly swarmId: string;
        readonly prompt: Pick<RaceStart, "task" | "attachments" | "context"> & {
          readonly id: MessageId;
        };
      };
    },
  ) => Effect.Effect<Swarm, OrchestratorMcpFailure>;
  /** What the lead's folder has and a worker's own copy will not have, or null. */
  readonly missingInCopies: (leadThreadId: ThreadId) => Effect.Effect<string | null>;
  readonly raceStart: (
    scope: McpInvocationScope,
    input: RaceStart,
  ) => Effect.Effect<Swarm, OrchestratorMcpFailure>;
  readonly raceAction: (
    scope: McpInvocationScope,
    input: RaceAction,
  ) => Effect.Effect<RaceActionResult, OrchestratorMcpFailure>;
  readonly acceptPeer: <A, E, R>(
    launch: Effect.Effect<A, E, R>,
    threadId?: ThreadId,
  ) => Effect.Effect<A, E | OrchestratorMcpFailure, R>;
  readonly resumePeer: <A, E, R>(
    threadId: ThreadId,
    send: Effect.Effect<A, E, R>,
    replay?: Effect.Effect<boolean>,
  ) => Effect.Effect<A, E | OrchestratorMcpFailure, R>;
  readonly cancelPeer: <A, E, R>(
    threadId: ThreadId,
    stop: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | OrchestratorMcpFailure, R>;
  readonly selectPeerWorker: (
    projectId: ProjectId,
    target: OrchestratorMcpTarget | undefined,
    lead: LeadModel | undefined,
  ) => Effect.Effect<OrchestratorMcpTarget, OrchestratorMcpFailure>;
  /** Fails unless the session is of a paired computer that may start workers here. */
  readonly requirePaired: (
    sessionId: string | undefined,
  ) => Effect.Effect<void, OrchestratorMcpFailure>;
  readonly peerCapacity: (
    sessionId: string,
    projectId: ProjectId,
    target?: OrchestratorMcpTarget,
  ) => Effect.Effect<SwarmCapacity, OrchestratorMcpFailure>;
  readonly exportBranch: (
    scope: McpInvocationScope,
    threadId: ThreadId,
    base: string,
  ) => Effect.Effect<
    SwarmCommitBundle,
    OrchestratorMcpFailure,
    Effect.Services<ReturnType<typeof PeerBranchTransfer.stage>>
  >;
  /** The person's choice for the workers of a group that have not started. */
  readonly setRunOn: (
    swarmId: string,
    runOn: SwarmRunOn,
  ) => Effect.Effect<void, OrchestratorMcpFailure>;
  readonly send: (
    scope: McpInvocationScope,
    input: { readonly workerId: string; readonly message: string },
  ) => Effect.Effect<SwarmWorker, OrchestratorMcpFailure>;
  readonly sendAll: (
    scope: McpInvocationScope,
    input: { readonly swarmId?: string | undefined; readonly message: string },
  ) => Effect.Effect<
    {
      readonly workers: ReadonlyArray<SwarmWorker>;
      readonly failures: ReadonlyArray<SwarmSendFailure>;
    },
    OrchestratorMcpFailure
  >;
  /**
   * Waits until any or all of the caller's workers ended or need an answer. An ended worker counts
   * once. Never fails at the time limit: the group then shows who still works.
   */
  readonly wait: (
    scope: McpInvocationScope,
    input: { readonly swarmId?: string | undefined; readonly until: "any" | "all" },
  ) => Effect.Effect<
    {
      readonly swarm: Swarm;
      readonly results: ReadonlyArray<WorkerResult>;
      readonly timedOut: boolean;
    },
    OrchestratorMcpFailure
  >;
  readonly read: (
    scope: McpInvocationScope,
    workerId: string,
  ) => Effect.Effect<
    { readonly worker: SwarmWorker; readonly result: string | null },
    OrchestratorMcpFailure
  >;
  /** The groups the calling thread is in, or every recent group for a client. */
  readonly list: (
    scope: McpInvocationScope,
    threadId?: ThreadId,
    options?: { readonly includeActivity?: boolean; readonly racesOnly?: boolean },
  ) => Effect.Effect<
    Pick<typeof SwarmListResult.Type, "swarms" | "running" | "limit" | "computers">,
    OrchestratorMcpFailure
  >;
  readonly raceStatuses: () => Effect.Effect<ReadonlyArray<RaceLeadStatus>, OrchestratorMcpFailure>;
  /** Stops one worker with what it started, or a whole group. */
  readonly stop: (
    scope: McpInvocationScope,
    input: { readonly workerId?: string | undefined; readonly swarmId?: string | undefined },
  ) => Effect.Effect<Swarm, OrchestratorMcpFailure>;
  /** Emits when a group may look different. Subscribed once this returns, so look after it. */
  readonly subscribeChanges: (
    includeActivity?: boolean,
  ) => Effect.Effect<Stream.Stream<void>, never, Scope.Scope>;
}

export class Swarms extends Context.Service<Swarms, SwarmsShape>()("t3/swarm/Swarms") {}
export const PeerSwarmAdmission = Context.Reference<
  Pick<
    SwarmsShape,
    "requirePaired" | "acceptPeer" | "resumePeer" | "cancelPeer" | "selectPeerWorker"
  >
>("t3/swarm/PeerSwarmAdmission", {
  defaultValue: () => {
    const unsupported = Effect.fail(
      new OrchestratorMcpFailure({
        code: "capability_denied",
        message: "This machine does not support incoming swarm workers.",
      }),
    );
    return {
      requirePaired: () => Effect.fail(incomingWorkersDisabled),
      acceptPeer: () => unsupported,
      resumePeer: (_threadId, send) => send,
      cancelPeer: () => unsupported,
      selectPeerWorker: () => unsupported,
    };
  },
});

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const isFailure = Schema.is(OrchestratorMcpFailure);
const stored = <A, R>(
  effect: Effect.Effect<A, SwarmStore.SwarmStoreError | OrchestratorMcpFailure, R>,
) =>
  effect.pipe(
    Effect.mapError((error) =>
      isFailure(error)
        ? error
        : new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: `The agent group could not be read or saved: ${error.message}`,
          }),
    ),
  );

const oneLine = (text: string) => text.replace(/\s+/gu, " ").trim();
const titleOf = (task: SwarmTask) => task.title ?? graphemePrefix(oneLine(task.task), 80);
const raceTitle = (task: string) => {
  const text = oneLine(task);
  const prefix = graphemePrefix(text, 80);
  if (prefix === text) return text;
  if (/\s/u.test(text.slice(prefix.length, prefix.length + 1))) return prefix.trimEnd() + "…";
  return prefix.replace(/\s+\S*$/u, "").trimEnd() + "…";
};
const lastLineOf = (text: string | undefined) => {
  const line = text?.trimEnd().split(/\r?\n/u).at(-1)?.trim();
  return line ? graphemePrefix(line, LAST_LINE_KEPT) : null;
};

const waitOf = (
  reason: SwarmWaitReason | SwarmWaitDetail | null,
): Pick<Swarm, "waitingFor" | "waitingDetail"> => {
  if (reason === "load") return { waitingFor: "memory", waitingDetail: reason };
  if (reason === "folder") return { waitingFor: "limit", waitingDetail: reason };
  return { waitingFor: reason };
};

/** Workers often conclude at the end, so a long result keeps its opening and its last part. */
const shortResult = (text: string) => {
  if (text.length <= WAIT_RESULT_KEPT) return text;
  const opening = graphemePrefix(text, WAIT_RESULT_OPENING);
  const cut = "\n[...]\n";
  return `${opening}${cut}${text.slice(opening.length + cut.length - WAIT_RESULT_KEPT)}`;
};

const endedStateOf = (
  status: OrchestrationV2Subagent["status"] | OrchestratorMcpDelegatedTaskStatus,
): SwarmStore.EndedState | undefined => {
  switch (status) {
    case "completed":
      return "done";
    case "failed":
      return "failed";
    case "cancelled":
    case "interrupted":
      return "stopped";
    default:
      return undefined;
  }
};
const isEnded = (worker: SwarmWorker) =>
  worker.state === "done" || worker.state === "failed" || worker.state === "stopped";
const isSettled = (worker: SwarmWorker) => isEnded(worker) || worker.state === "blocked";

const clashEpisode = (clash: NonNullable<Swarm["clashes"]>[number]) =>
  JSON.stringify([
    clash.kind,
    clash.path,
    clash.symbol,
    ...[clash.left, clash.right]
      .map(({ path, threadIds }) => JSON.stringify([path, threadIds.toSorted()]))
      .toSorted(),
  ]);

export function swarmClashText(clash: NonNullable<Swarm["clashes"]>[number]): string {
  return clash.kind === "both"
    ? `${clash.left.title} and ${clash.right.title} both changed ${clash.symbol} in ${clash.path}.`
    : `${clash.left.title} and ${clash.right.title} have changes that clash at ${clash.symbol} in ${clash.path}.`;
}

const countsOf = (workers: ReadonlyArray<SwarmWorker>): SwarmCounts => {
  const counts = { queued: 0, working: 0, blocked: 0, done: 0, failed: 0, stopped: 0 };
  for (const worker of workers) counts[worker.state] += 1;
  return counts;
};

const make = Effect.gen(function* () {
  const engine = Option.getOrUndefined(yield* Effect.serviceOption(DecisionEngine.DecisionEngine));
  const store = yield* SwarmStore.SwarmStore;
  const guard = Option.getOrUndefined(
    yield* Effect.serviceOption(CollisionGuard.CollisionGuardService),
  );
  const providers = yield* ProviderRegistry;
  const orchestrator = yield* OrchestratorMcpService.OrchestratorMcpService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const launch = yield* ThreadLaunchService;
  const setup = yield* WorktreeSetupTracker;
  const settings = yield* ServerSettings.ServerSettingsService;
  const host = yield* HostResources.HostResources;
  const links = yield* PeerLinks.PeerLinks;
  const forwarding = yield* PeerForwarding.PeerForwarding;
  const remote = yield* RemoteDelegation.RemoteDelegation;
  const projects = yield* Project.ProjectService;
  const messageIntake = yield* Effect.context<
    | ThreadManagement.ThreadManagementService
    | FileSystem.FileSystem
    | ServerConfig.ServerConfig
    | DocumentText.DocumentText
  >();
  const branchTransfer = yield* Effect.context<
    | FileSystem.FileSystem
    | Path.Path
    | PeerLinks.PeerLinks
    | HttpClient.HttpClient
    | HandoffGit.HandoffGit
  >();
  const pairs = yield* PairKeys.PairKeys;
  const random = yield* SecureRandom.SecureRandom;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const hereId = yield* environment.getEnvironmentId;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const fox = Option.getOrUndefined(yield* Effect.serviceOption(FoxWorkspace));
  const raceGit = yield* makeRaceGit;
  const home = yield* ResultHome;
  const folderPrograms = yield* FolderPrograms;
  const raceLock = yield* Semaphore.make(1);
  const threadDispatch = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const projections = yield* ProjectionStoreV2;
  const checkQueue = yield* Queue.sliding<void>(1);
  const wakeChecks = Queue.offer(checkQueue, undefined).pipe(Effect.asVoid);
  const taskFolders = yield* TaskFolders.TaskFolders;
  const identities = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const repositoryKey = Effect.fn("Swarms.repositoryKey")((cwd: string) =>
    identities.resolve(cwd).pipe(
      Effect.map((identity) => identity?.canonicalKey),
      Effect.mapError(() => invalid("Could not read a worker repository's identity.")),
    ),
  );
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const commitsLeftOut = yield* makeCommitsLeftOut;
  const changedIn = Effect.fn("Swarms.changedIn")(function* (cwd: string, baseCommit: string) {
    const [tracked, untracked] = yield* Effect.all(
      [
        git.execute({
          operation: "swarm.changedFiles.tracked",
          cwd,
          args: ["diff", "--name-only", "--no-ext-diff", "--no-renames", "-z", baseCommit, "--"],
        }),
        git.execute({
          operation: "swarm.changedFiles.untracked",
          cwd,
          args: ["ls-files", "--others", "--exclude-standard", "-z"],
        }),
      ],
      { concurrency: 2 },
    );
    if (tracked.stdoutTruncated || untracked.stdoutTruncated) return null;
    return [...tracked.stdout.split("\0"), ...untracked.stdout.split("\0")].filter(
      (file) => file !== "" && !file.endsWith("/"),
    );
  });
  const changedFiles = yield* Cache.make({
    capacity: 512,
    timeToLive: "2 seconds",
    lookup: Effect.fn("Swarms.changedFiles")(
      function* (key: string) {
        const [rootCommit = "", cwd = ""] = key.split("\0", 2);
        const folder = yield* taskFolders.find(cwd);
        const nested = folder?.projectPath === cwd ? folder.repositories : [];
        const repositories = [
          ...(rootCommit === "" ? [] : [{ worktreePath: cwd, baseCommit: rootCommit }]),
          ...nested,
        ];
        if (
          repositories.length === 0 ||
          repositories.some(({ baseCommit }) => baseCommit === undefined)
        ) {
          return null;
        }
        const results = yield* Effect.forEach(
          repositories,
          Effect.fnUntraced(function* (repository) {
            const relative = path.relative(cwd, repository.worktreePath);
            if (
              path.isAbsolute(relative) ||
              relative.startsWith(".." + path.sep) ||
              relative === ".."
            )
              return null;
            const files = yield* changedIn(repository.worktreePath, repository.baseCommit!);
            const prefix = relative === "" ? "" : relative.split(path.sep).join("/") + "/";
            return files?.map((file) => prefix + file) ?? null;
          }),
          { concurrency: 4 },
        );
        if (results.some((files) => files === null)) return null;
        const paths = [...new Set(results.flatMap((files) => files ?? []))].sort();
        return { count: paths.length, paths };
      },
      Effect.orElseSucceed(() => null),
    ),
  });
  const localMachine = yield* Effect.cachedWithTTL(
    environment.getDescriptor.pipe(
      Effect.map(({ label, platform }) => ({ label, os: platform.os })),
    ),
    "2 seconds",
  );
  const peerMachines = new Map<EnvironmentId, SwarmCapacity["machine"]>();
  const layerScope = yield* Effect.scope;
  const starting = yield* Semaphore.make(1);
  const admission = yield* Semaphore.make(1);
  const wakes = yield* Queue.sliding<void>(1);
  const changed = yield* PubSub.sliding<void>(1);
  const outputChanged = yield* PubSub.sliding<void>(1);
  const output = yield* CommandOutputHub.CommandOutputHub;
  const watchOutput = yield* SubscriptionRef.make(false);
  const activityLines = new Map<ThreadId, NonNullable<SwarmWorker["lastActivity"]>>();
  let activeWorkers = new Set<ThreadId>();
  yield* forkParked(
    SubscriptionRef.changes(watchOutput).pipe(
      Stream.changes,
      Stream.switchMap((active) => (active ? output.activityLines : Stream.empty)),
      Stream.runForEach((frame) =>
        Effect.gen(function* () {
          let updated = false;
          for (const line of frame) {
            const { threadId } = line;
            const previous = activityLines.get(threadId);
            if (
              !activeWorkers.has(threadId) ||
              (previous?.kind === line.kind &&
                previous.text === line.text &&
                previous.output === line.output)
            )
              continue;
            activityLines.delete(threadId);
            activityLines.set(threadId, line);
            updated = true;
          }
          while (activityLines.size > ACTIVITY_THREADS_KEPT) {
            const oldest = activityLines.keys().next();
            if (!oldest.done) activityLines.delete(oldest.value);
          }
          if (updated) yield* PubSub.publish(outputChanged, undefined);
        }),
      ),
    ),
  );
  /** Threads inside `wait`, which do nothing until a worker of theirs gets a place. */
  const waitingInTurn = new Map<ThreadId, number>();
  let waitingFor: SwarmWaitReason | SwarmWaitDetail | null = null;
  let queuedParents: ReadonlySet<ThreadId> = new Set();

  const wake = Queue.offer(wakes, undefined).pipe(Effect.asVoid);
  const announce = PubSub.publish(changed, undefined).pipe(Effect.asVoid);
  const shellOf = (threadId: ThreadId) =>
    threads.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));
  const limits = settings.getSettings.pipe(
    Effect.map((current) => ({
      workers: current.swarmWorkerLimit,
      depth: current.swarmDepthLimit,
      runOn: current.swarmRunOn,
    })),
    Effect.mapError((error) => invalid(`The settings could not be read: ${error.message}`)),
  );

  /** Calls the delegation tools as the thread that asked for the worker. */
  const scopeOf = (shell: OrchestrationV2ThreadShell, workerId: string) =>
    ({
      environmentId: hereId,
      capabilities: new Set(["orchestration"] as const),
      issuedAt: 0,
      requestNamespace: `swarm:${workerId}`,
      thread: {
        threadId: shell.id,
        providerSessionId: `swarm:${workerId}`,
        providerInstanceId: shell.providerInstanceId,
      },
      client: undefined,
    }) satisfies McpInvocationScope;
  const peerThread = yield* Cache.makeWith(
    Effect.fn("Swarms.peerThread")(function* (key: string) {
      const [environmentId, threadId, parentId, workerId] = key.split("\0");
      const parent = yield* shellOf(ThreadId.make(parentId!));
      if (parent === null) return null;
      return yield* forwarding
        .readThread(scopeOf(parent, workerId!), EnvironmentId.make(environmentId!), {
          threadId: ThreadId.make(threadId!),
          limit: 1,
          runLimit: 1,
        })
        .pipe(
          Effect.timeout("3 seconds"),
          Effect.catch((error) =>
            Effect.as(
              Effect.logInfo("reading a worker on another computer failed", {
                workerId,
                message: error.message,
              }),
              null,
            ),
          ),
        );
    }),
    {
      capacity: 512,
      timeToLive: (read) =>
        Exit.isSuccess(read) && read.value !== null ? "2 seconds" : "5 seconds",
    },
  );
  type PeerThread = NonNullable<Effect.Success<ReturnType<typeof forwarding.readThread>>>;
  /** What each remote worker's computer last said. It stays shown while that computer is silent. */
  const lastPeerThreads = new Map<string, PeerThread>();
  const readPeer = Effect.fnUntraced(function* (row: SwarmStore.WorkerRow) {
    if (row.threadId === null) return null;
    const read = yield* Cache.get(
      peerThread,
      [row.environmentId, row.threadId, row.parentThreadId, row.workerId].join("\0"),
    );
    if (read !== null) {
      if (lastPeerThreads.size >= 512 && !lastPeerThreads.has(row.workerId))
        lastPeerThreads.clear();
      lastPeerThreads.set(row.workerId, read);
    }
    return read;
  });

  const depthOf = Effect.fnUntraced(function* (threadId: ThreadId) {
    let depth = 0;
    let shell = yield* shellOf(threadId);
    while (shell?.lineage.relationshipToParent === "subagent" && shell.lineage.parentThreadId) {
      depth += 1;
      shell = yield* shellOf(shell.lineage.parentThreadId);
    }
    const delegated = shell?.delegatedFrom;
    if (delegated == null) return depth;
    return depth + (delegated.swarmWorker === true ? (delegated.swarmDepth ?? 1) : 1);
  });

  const questions = new Map<
    string,
    {
      request: ReturnType<typeof workerQuestionRequest>;
      direct: string | null;
      promoted: string | null;
      revision: number;
      retryAt: number;
      pending: boolean;
    }
  >();
  let refiningQuestions = 0;
  const questionOf = Effect.fnUntraced(
    function* (row: SwarmStore.WorkerRow) {
      if (row.taskId === null) return null;
      const key = `${row.taskId}\0${row.endedAt}`;
      let entry = questions.get(key);
      if (!entry) {
        const { subagents } = yield* threads.getThreadRecords(row.parentThreadId, ["subagents"], {
          subagentIds: [row.taskId],
        });
        const result = subagents[0]?.result;
        if (!result) return null;
        const direct = workerQuestionText(result);
        entry = questions.get(key) ?? {
          request: workerQuestionRequest(result),
          direct: direct ? graphemePrefix(oneLine(direct), LAST_LINE_KEPT) : null,
          promoted: null,
          revision: -1,
          retryAt: 0,
          pending: false,
        };
        if (questions.size >= 512) {
          const oldest = questions.keys().next();
          if (!oldest.done) questions.delete(oldest.value);
        }
        questions.set(key, entry);
      }
      if (entry.direct !== null) return entry.direct;
      if (!engine || entry.promoted !== null) return entry.promoted;
      const revision = yield* engine.revision;
      const now = yield* Clock.currentTimeMillis;
      const cached = entry;
      if (
        (cached.revision !== revision || now >= cached.retryAt) &&
        !cached.pending &&
        refiningQuestions < 4
      ) {
        cached.pending = true;
        refiningQuestions++;
        yield* engine.decide(cached.request).pipe(
          Effect.tap((decision) =>
            Effect.sync(() => {
              if (decision.by === "model" && decision.choice === "question") {
                cached.promoted = graphemePrefix(
                  oneLine(cached.request.state.text ?? ""),
                  LAST_LINE_KEPT,
                );
              }
              cached.revision = revision;
              cached.retryAt = decision.by === "fallback" ? now + 30_000 : Infinity;
            }),
          ),
          Effect.tap((decision) =>
            decision.by === "model" && decision.choice === "question" ? announce : Effect.void,
          ),
          Effect.ensuring(
            Effect.sync(() => {
              refiningQuestions--;
              cached.pending = false;
            }),
          ),
          Effect.forkIn(layerScope),
        );
      }
      return cached.promoted;
    },
    Effect.orElseSucceed(() => null),
  );
  const lastMessageAt = (shell: OrchestrationV2ThreadShell) => {
    const at = shell.latestUserAuthoredMessageAt ?? shell.latestUserMessageAt;
    return at === null ? null : DateTime.formatIso(at);
  };

  const view = Effect.fnUntraced(function* (row: SwarmStore.WorkerRow, includeFiles = false) {
    const local = row.environmentId === hereId;
    const shell = row.threadId === null || !local ? null : yield* shellOf(row.threadId);
    const link = local
      ? undefined
      : yield* links.get(row.environmentId).pipe(
          Effect.map(Option.getOrUndefined),
          Effect.orElseSucceed(() => undefined),
        );
    const silent = !local && (yield* links.lastReachable(row.environmentId)) === false;
    // An ended worker has no news worth the wait for a computer that is off.
    const answer =
      link === undefined || (silent && row.endedAt !== null) ? null : yield* readPeer(row);
    // One cut call marks the computer unreachable, so an answer now counts for more.
    const disconnected =
      !local &&
      row.environmentId !== anyMachine &&
      (link === undefined ||
        (answer === null &&
          (link.lastError !== null || (yield* links.lastReachable(row.environmentId)) === false)));
    const peer = answer ?? (local ? null : (lastPeerThreads.get(row.workerId) ?? null));
    const pendingRequest =
      shell?.pendingRuntimeRequest ?? peer?.thread.pendingRuntimeRequest ?? null;
    const blocked =
      pendingRequest !== null
        ? pendingRequest.blocking !== false
        : peer?.thread.status === "waiting" && peer.thread.pendingRequestCount > 0;
    const answered =
      shell !== null &&
      (shell.activeRunId !== null || (lastMessageAt(shell) ?? "") > (row.endedAt ?? ""));
    // Nobody answers a racer, and a failed or stopped worker asks for nothing.
    const question =
      row.state === "done" && row.raceTarget === null && !answered ? yield* questionOf(row) : null;
    const activity =
      local && row.state === "running" && row.threadId !== null
        ? activityLines.get(row.threadId)
        : undefined;
    const model = shell?.modelSelection.model ?? peer?.thread.model ?? row.task.model ?? null;
    const { wantedModel } = row.task;
    const { hooksNotRun, notSigned } =
      local && row.threadId !== null
        ? yield* commitsLeftOut.read(row.threadId)
        : (peer?.thread ?? {});
    const lastActivity =
      row.raceTarget !== null && activity?.kind === "command"
        ? { ...activity, text: commandLine(activity.text) }
        : activity;
    return {
      workerId: row.workerId,
      title: titleOf(row.task),
      state:
        question !== null
          ? "blocked"
          : row.pendingStop
            ? row.threadId === null
              ? "queued"
              : "working"
            : row.state === "running"
              ? blocked
                ? "blocked"
                : "working"
              : row.state === "starting"
                ? "working"
                : row.state,
      reason:
        [
          question,
          row.pendingStop
            ? "Stop not confirmed"
            : row.raceTarget !== null && shell?.lastErrorClass === "usage_limit"
              ? (shell.lastError ?? row.reason)
              : row.reason,
          row.placementReason,
        ]
          .filter((reason) => reason !== null)
          .join("\n") || null,
      depth: row.depth,
      parentThreadId: row.parentThreadId,
      environmentId: row.environmentId,
      machine: local
        ? yield* localMachine
        : (peerMachines.get(row.environmentId) ??
          (link === undefined ? null : { label: link.label, os: "unknown" })),
      ...(disconnected ? { disconnected: true as const } : {}),
      ...(includeFiles && row.places !== null ? { places: row.places } : {}),
      pendingRequest,
      threadId: row.threadId,
      taskId: row.taskId,
      provider:
        shell?.providerInstanceId ?? peer?.thread.providerInstanceId ?? row.task.provider ?? null,
      model,
      ...(wantedModel === undefined || peer == null || model === wantedModel
        ? {}
        : { wantedModel }),
      ...(hooksNotRun === undefined ? {} : { hooksNotRun }),
      ...(notSigned === undefined ? {} : { notSigned }),
      ...(row.raceTarget?.effort ? { effort: row.raceTarget.effort } : {}),
      branch: local ? (shell?.branch ?? null) : row.returnedBranch,
      changedFiles:
        includeFiles && row.task.shared !== true && shell?.worktreePath != null
          ? yield* Cache.get(changedFiles, `${row.baseCommit ?? ""}\0${shell.worktreePath}`)
          : null,
      ...(lastActivity === undefined ? {} : { lastActivity }),
      lastLine:
        lastActivity?.text ??
        lastLineOf(shell?.latestVisibleMessage?.text ?? peer?.items.at(-1)?.text ?? undefined),
      createdAt: row.createdAt,
      startedAt: row.startedAt,
      endedAt: row.endedAt,
    } satisfies SwarmWorker;
  });

  const raceView = Effect.fnUntraced(function* (
    race: SwarmStore.RaceState,
    leadThreadId: ThreadId,
    rows: ReadonlyArray<SwarmStore.WorkerRow>,
  ) {
    const lead = race.kept === null || race.undone ? null : yield* shellOf(leadThreadId);
    const homeId = race.undone ? undefined : race.kept?.homeId;
    const added =
      homeId !== undefined && (yield* home.isAdded(homeId).pipe(Effect.orElseSucceed(() => false)));
    const undone = race.undone || (homeId !== undefined && !added);
    const availableWorkerIds = yield* Effect.filter(
      rows,
      Effect.fnUntraced(function* (row) {
        const child = row.threadId === null ? null : yield* shellOf(row.threadId);
        return (
          child?.worktreePath != null &&
          (yield* fs.exists(child.worktreePath).pipe(Effect.orElseSucceed(() => false)))
        );
      }),
      { concurrency: 4 },
    ).pipe(Effect.map((available) => available.map(({ workerId }) => workerId)));
    const measured = rows.flatMap((row) =>
      row.raceResult == null || row.raceResult.evidence.checkReason === "checkout-changed"
        ? []
        : [{ workerId: row.workerId, ...row.raceResult.evidence }],
    );
    const settled = rows.every(
      (row) => row.endedAt !== null && (row.state !== "done" || row.raceResult !== undefined),
    );
    return {
      results: Object.fromEntries(
        rows.flatMap((row) =>
          row.raceResult === undefined ? [] : [[row.workerId, row.raceResult?.evidence ?? null]],
        ),
      ),
      suggestion: settled ? suggestRaceWinner(measured.filter(({ files }) => files > 0)) : null,
      kept: undone ? null : (race.kept?.workerId ?? null),
      availableWorkerIds,
      canUndo:
        added &&
        lead !== null &&
        lead.activeRunId === null &&
        (yield* home.canTakeBack(homeId).pipe(Effect.orElseSucceed(() => false))),
      undone,
      cleanupPending: (race.kept?.cleanup.length ?? 0) > 0,
      ...(undone || race.kept?.keptFolders === undefined
        ? {}
        : { keptFolders: race.kept.keptFolders }),
    } satisfies RaceView;
  });

  const swarmView = Effect.fnUntraced(function* (
    swarm: SwarmStore.SwarmRow,
    rows: ReadonlyArray<SwarmStore.WorkerRow>,
    includeFiles = false,
    includeClashes = true,
  ) {
    const workers = yield* Effect.forEach(rows, (row) => view(row, includeFiles), {
      concurrency: 8,
    });
    const counts = countsOf(workers);
    const threadIds = new Set([swarm.leadThreadId, ...workers.map((worker) => worker.threadId)]);
    const snapshot = yield* (includeClashes ? guard?.snapshot : undefined) ?? Effect.undefined;
    const candidates = (snapshot?.clashes ?? []).filter(({ left, right }) =>
      [...left.threadIds, ...right.threadIds].some((threadId) => threadIds.has(threadId)),
    );
    const races =
      candidates.length === 0
        ? new Map<ThreadId, RaceMember>()
        : yield* stored(store.raceMemberships(hereId));
    const clashes = candidates.flatMap((candidate) => {
      const clash = visibleClash(races, candidate);
      return clash !== null &&
        [...clash.left.threadIds, ...clash.right.threadIds].some((id) => threadIds.has(id))
        ? [clash]
        : [];
    });
    const { race: state, runOn, ...group } = swarm;
    const race = state === null ? {} : { race: yield* raceView(state, swarm.leadThreadId, rows) };
    return {
      ...group,
      ...race,
      ...(runOn === null ? {} : { runOn }),
      environmentId: hereId,
      counts,
      ...(counts.queued === 0 ? { waitingFor: null } : waitOf(waitingFor)),
      workers,
      ...(clashes.length === 0 ? {} : { clashes }),
    } satisfies Swarm;
  });

  const taskInput = (row: SwarmStore.WorkerRow) => {
    const provider = row.task.provider === "any" ? undefined : row.task.provider;
    const model = row.task.model === "any" ? undefined : row.task.model;
    return {
      task: row.task.task,
      title: titleOf(row.task),
      isolation: row.task.shared === true ? "shared" : "worktree",
      mode: "async",
      clientRequestId: row.workerId,
      ...(row.task.startedByUser === true ? { startedByUser: true as const } : {}),
      target:
        provider === undefined && model === undefined
          ? undefined
          : {
              ...(provider === undefined ? {} : { driverKind: ProviderDriverKind.make(provider) }),
              ...(model === undefined ? {} : { model }),
            },
    } satisfies Parameters<typeof orchestrator.delegateTask>[1];
  };

  const startWorker = Effect.fn("Swarms.startWorker")(function* (
    row: SwarmStore.WorkerRow,
    parent: OrchestrationV2ThreadShell,
    placement: Placement | undefined,
  ) {
    if (row.environmentId !== hereId) {
      const { target } = taskInput(row);
      const inherited = parent.modelSelection.model;
      const wantedModel =
        target?.model ??
        (target === undefined && OrchestratorMcpService.SOL.test(inherited)
          ? inherited
          : undefined);
      // Only a queued row takes a changed task.
      if (wantedModel !== undefined) {
        yield* store.setTask(row.workerId, { ...row.task, wantedModel });
      }
    }
    if (!(yield* store.claim(row.workerId))) return;
    if (placement !== undefined) {
      yield* store.place(row.workerId, row.environmentId, placement.reason, placement.places);
    }
    const task = yield* Effect.result(
      Effect.gen(function* () {
        const input = taskInput(row);
        if (row.environmentId !== hereId) {
          const checkout =
            parent.worktreePath ??
            (yield* projects.getById(parent.projectId).pipe(
              Effect.map((project) => Option.getOrUndefined(project)?.workspaceRoot),
              Effect.mapError(() => invalid("The lead project could not be read.")),
            ));
          if (checkout === undefined) return yield* invalid("The lead project was not found.");
          const base =
            row.baseCommit ??
            (yield* git.resolveCommit({ cwd: checkout, revision: "HEAD" }).pipe(
              Effect.map(({ commitSha }) => commitSha),
              Effect.mapError(() => invalid("The lead checkout has no commit to send.")),
            ));
          yield* stored(store.setBaseCommit(row.workerId, base));
          return yield* orchestrator.delegateTask(scopeOf(parent, row.workerId), {
            ...input,
            target: { ...input.target, environmentId: row.environmentId },
            afterParentRun: true,
            swarmWorker: true,
            swarmDepth: row.depth,
            swarmBase: { cwd: checkout, commit: base },
            ...(row.task.system === undefined ? {} : { swarmSystem: row.task.system }),
          });
        }
        let target = row.raceTarget ?? input.target ?? row.automaticTarget;
        if (target == null) {
          target = yield* orchestrator.selectSwarmWorker(parent.projectId);
          yield* stored(store.setAutomaticTarget(row.workerId, target));
        }
        const race =
          row.raceTarget === null ? null : (yield* stored(store.swarm(row.swarmId)))?.race;
        return yield* orchestrator.delegateTask(scopeOf(parent, row.workerId), {
          ...(race == null
            ? {}
            : {
                quiet: true as const,
                worktreeBase: race.base,
                worktreeSnapshot: race.snapshot === true,
                raceMessageId: race.messageId,
              }),
          ...input,
          target,
          afterParentRun: true,
          saveWorktreeBase: (commit) => stored(store.setBaseCommit(row.workerId, commit)),
        });
      }),
    );
    if (task._tag === "Failure") {
      if (row.environmentId !== hereId) {
        const reason =
          task.failure.code === "swarm_at_capacity"
            ? "limit"
            : task.failure.code === "orchestration_error"
              ? "machine"
              : null;
        if (reason !== null) {
          yield* store.requeue(row.workerId, task.failure.message);
          return reason;
        }
      }
      yield* store.ended(row.workerId, "failed", task.failure.message);
      return;
    }
    yield* store.started(row.workerId, {
      taskId: task.success.taskId,
      threadId: task.success.remoteChild?.threadId ?? task.success.childThreadId,
    });
    const ended = endedStateOf(task.success.status);
    if (ended !== undefined) {
      yield* store.ended(row.workerId, ended, ended === "failed" ? task.success.summary : null);
      if (row.raceTarget !== null && ended === "done") yield* wakeChecks;
    }
  });
  /**
   * Workers that hold a place. One that only waits for its own workers gives its place up, or a
   * full machine of such workers would stand still.
   */
  const occupied = Effect.fnUntraced(function* (open: ReadonlyArray<SwarmStore.WorkerRow>) {
    const parents = new Set(open.map((row) => row.parentThreadId));
    let count = 0;
    for (const row of open) {
      if (row.state === "queued" || row.environmentId !== hereId) continue;
      if (row.threadId !== null && parents.has(row.threadId)) {
        if (waitingInTurn.has(row.threadId)) continue;
        if ((yield* shellOf(row.threadId))?.activeRunId === null) continue;
      }
      count += 1;
    }
    return count + (yield* store.incoming());
  });

  const full = new OrchestratorMcpFailure({
    code: "swarm_at_capacity",
    message: "This machine has no free place for a swarm worker.",
  });
  const checkCapacity = Effect.fn("Swarms.checkCapacity")(function* () {
    const { workers } = yield* limits;
    if ((yield* stored(Effect.flatMap(store.open, occupied))) >= workers) return yield* full;
    if ((yield* host.readPressure).memory === "severe") {
      return yield* new OrchestratorMcpFailure({
        code: "swarm_at_capacity",
        message: "This machine is short of memory.",
      });
    }
  });
  const acceptPeer: SwarmsShape["acceptPeer"] = Effect.fn("Swarms.acceptPeer")(function* <A, E, R>(
    launch: Effect.Effect<A, E, R>,
    threadId?: ThreadId,
  ) {
    const result = yield* admission.withPermitsIfAvailable(1)(
      Effect.gen(function* () {
        if (threadId !== undefined && (yield* stored(store.incomingStopped(threadId)))) {
          return yield* invalid("This swarm worker was stopped before it started.");
        }
        yield* checkCapacity();
        return yield* launch;
      }),
    );
    return Option.isSome(result) ? result.value : yield* full;
  });
  const readPairs = pairs.list.pipe(
    Effect.tapError((cause) => Effect.logWarning("Paired computers could not be read", { cause })),
  );
  const pairedComputers = readPairs.pipe(
    Effect.orElseSucceed((): ReadonlyArray<PairKeys.PairRow> => []),
  );
  const requirePaired: SwarmsShape["requirePaired"] = Effect.fn("Swarms.requirePaired")(
    function* (sessionId) {
      const paired =
        sessionId !== undefined &&
        (yield* pairedComputers).some(
          (row) => row.sessionId === sessionId && PairKeys.allowsWorkers(row.access),
        );
      if (!paired) return yield* incomingWorkersDisabled;
    },
  );
  const resumePeer: SwarmsShape["resumePeer"] = Effect.fn("Swarms.resumePeer")(function* <A, E, R>(
    threadId: ThreadId,
    send: Effect.Effect<A, E, R>,
    replay?: Effect.Effect<boolean>,
  ) {
    if (!(yield* stored(store.isIncoming(threadId)))) return yield* send;
    if (replay !== undefined && (yield* replay)) return yield* send;
    const result = yield* admission.withPermitsIfAvailable(1)(
      Effect.gen(function* () {
        if ((yield* stored(store.incoming(threadId))) === 0) {
          const current = yield* settings.getSettings.pipe(
            Effect.mapError(() => invalid("Could not read this computer's settings.")),
          );
          if (!current.acceptRemoteSwarmWorkers) {
            yield* requirePaired((yield* shellOf(threadId))?.linkOrigin?.sessionId);
          }
          yield* checkCapacity();
        }
        return yield* send;
      }),
    );
    return Option.isSome(result) ? result.value : yield* full;
  });
  const cancelPeer: SwarmsShape["cancelPeer"] = Effect.fn("Swarms.cancelPeer")(function* <A, E, R>(
    threadId: ThreadId,
    stop: Effect.Effect<A, E, R>,
  ) {
    const result = yield* admission.withPermitsIfAvailable(1)(
      stored(store.stopIncoming(threadId)).pipe(Effect.andThen(stop), Effect.uninterruptible),
    );
    if (Option.isSome(result)) return result.value;
    return yield* new OrchestratorMcpFailure({
      code: "swarm_at_capacity",
      message: "The receiving machine is starting a worker. Fox will retry the stop.",
    });
  });

  const roomHere = Effect.fn("Swarms.roomHere")(function* () {
    const { workers } = yield* limits;
    const used = yield* stored(Effect.flatMap(store.open, occupied));
    const { memory } = yield* host.readPressure;
    return {
      free: memory === "severe" ? 0 : Math.max(0, workers - used),
      used,
      limit: workers,
      memoryFree: (yield* host.read).availableMemoryBytes,
    };
  });

  const peerCapacity: SwarmsShape["peerCapacity"] = Effect.fn("Swarms.peerCapacity")(
    function* (sessionId, projectId, target) {
      const current = yield* settings.getSettings.pipe(
        Effect.mapError(() => invalid("Could not read this machine's settings.")),
      );
      if (!current.acceptRemoteSwarmWorkers) yield* requirePaired(sessionId);
      const room = yield* roomHere();
      if (room.free > 0) {
        const wanted =
          target ??
          (current.swarmWorkerModelSelection === null
            ? undefined
            : {
                providerInstanceId: current.swarmWorkerModelSelection.instanceId,
                model: current.swarmWorkerModelSelection.model,
              });
        yield* orchestrator.selectSwarmWorker(projectId, wanted, { lead: undefined });
      }
      return { ...room, machine: yield* localMachine };
    },
  );

  /** Paired computers that let this one start workers there, and that its person sends work to. */
  const takesWork = (row: PairKeys.PairRow) =>
    row.sendsWork && PairKeys.allowsWorkers(row.theirAccess);
  const workerComputers = pairedComputers.pipe(
    Effect.map(
      (known) => new Set(known.filter(takesWork).map(({ environmentId }) => environmentId)),
    ),
  );
  /**
   * Paired computers that this one's person sends no work to, even when a task names them. Any
   * other computer may be one of them while they cannot be read.
   */
  const closedComputers = readPairs.pipe(
    Effect.map((known) => {
      const closed = new Set<string>(
        known.flatMap((row) => (row.sendsWork ? [] : [row.environmentId])),
      );
      return (environmentId: string) => closed.has(environmentId);
    }),
    Effect.orElseSucceed(() => (environmentId: string) => environmentId !== hereId),
  );

  /** Two computers that do not understand each other: names the one that needs the update. */
  const olderOf = Effect.fnUntraced(function* (environmentId: EnvironmentId, label: string) {
    const peer = yield* links.resolve(environmentId).pipe(Effect.option);
    if (Option.isNone(peer)) return "unreachable" as const;
    const theirs = peer.value.capabilities.swarmWorkers ?? 0;
    if (theirs === SWARM_WORKERS_VERSION) return null;
    return theirs < SWARM_WORKERS_VERSION ? label : (yield* localMachine).label;
  });

  const placement = Effect.fn("Swarms.placement")(function* (
    row: SwarmStore.WorkerRow,
    parent: OrchestrationV2ThreadShell,
    pin: string | undefined,
  ) {
    const own = yield* localMachine;
    const askedSystem = row.task.system;
    const target = taskInput(row).target;
    type Found = SwarmPlace & { readonly free: number; readonly reason: string | null };
    const place = (
      at: Pick<SwarmPlace, "environmentId" | "label">,
      state: SwarmPlace["state"],
      reason: string,
      detail?: string,
    ): Found => ({
      environmentId: at.environmentId,
      label: at.label,
      state,
      ...(detail === undefined ? {} : { detail }),
      free: 0,
      reason,
    });
    const wrongSystem = (
      at: Pick<SwarmPlace, "environmentId" | "label">,
      { os }: SwarmCapacity["machine"],
    ) =>
      askedSystem === undefined || os === askedSystem
        ? undefined
        : place(at, "system", `Runs ${os}, but this worker needs ${askedSystem}.`, askedSystem);
    const withRoom = (
      at: Pick<SwarmPlace, "environmentId" | "label">,
      { free, used, limit, memoryFree }: Omit<SwarmCapacity, "machine">,
    ): Found => ({
      ...place(at, "passed", "Another computer was chosen."),
      ...(free > 0
        ? {}
        : used !== undefined && limit !== undefined && used < limit
          ? { state: "memory" as const, reason: "Not enough memory." }
          : { state: "full" as const, reason: "No free worker slots." }),
      free,
      ...(used === undefined ? {} : { used }),
      ...(limit === undefined ? {} : { limit }),
      ...(memoryFree === undefined ? {} : { memoryFree }),
    });
    const lookHere = Effect.fnUntraced(function* () {
      const at = { environmentId: hereId, label: own.label };
      const mismatch = wrongSystem(at, own);
      if (mismatch !== undefined) return mismatch;
      const room = withRoom(at, yield* roomHere());
      if (room.free === 0) return room;
      const selected = yield* Effect.result(
        orchestrator.selectSwarmWorker(parent.projectId, target),
      );
      return selected._tag === "Success"
        ? room
        : place(at, "other", selected.failure.message, selected.failure.message);
    });
    const scope = scopeOf(parent, row.workerId);
    const lookThere = Effect.fnUntraced(function* (at: {
      readonly environmentId: EnvironmentId;
      readonly label: string;
    }) {
      const { environmentId, label } = at;
      const unreachable = place(at, "unreachable", "Could not reach this computer.");
      const project = yield* Effect.result(
        remote.swarmProject(scope, environmentId, parent.projectId),
      );
      if (project._tag === "Failure") {
        const { code, message } = project.failure;
        return code === "invalid_request" && message.startsWith("No project there")
          ? place(at, "no_project", "This computer has no matching project.")
          : code === "orchestration_error"
            ? unreachable
            : place(at, "other", message, message);
      }
      const checked = yield* Effect.result(
        forwarding.call(scope, PeerCapacityTool, environmentId, {
          action: "capacity",
          projectId: project.success,
          ...(target === undefined ? {} : { target }),
        }),
      );
      if (checked._tag === "Failure") {
        const { code, message } = checked.failure;
        if (code === "invalid_request" || message.includes("did not match this version")) {
          const older = yield* olderOf(environmentId, label);
          return older === "unreachable"
            ? unreachable
            : older === null
              ? place(at, "other", message, message)
              : place(
                  at,
                  "update",
                  older === label
                    ? `Update Fox on ${label} to use its workers.`
                    : `Update Fox on ${older} to use workers on ${label}.`,
                  older,
                );
        }
        return code === "orchestration_error" ? unreachable : place(at, "other", message, message);
      }
      const { capacity } = checked.success;
      peerMachines.set(environmentId, capacity.machine);
      return wrongSystem(at, capacity.machine) ?? withRoom(at, capacity);
    });

    const closed = yield* closedComputers;
    const linked =
      row.task.shared === true || pin === "local"
        ? []
        : yield* links.names.pipe(Effect.orElseSucceed(() => []));
    // A task that names no computer goes only where the person allowed workers by pairing.
    const known =
      pin === undefined && row.task.machine === undefined ? yield* workerComputers : undefined;
    const candidates = linked.filter(({ environmentId }) =>
      pin === undefined
        ? !closed(environmentId) && (known === undefined || known.has(environmentId))
        : environmentId === pin,
    );
    const here = pin === undefined || pin === "local" ? [yield* lookHere()] : [];
    const there = yield* Effect.forEach(
      candidates,
      (at) =>
        closed(at.environmentId)
          ? Effect.succeed(place(at, "closed", "It takes no work from this computer."))
          : lookThere(at),
      { concurrency: 4 },
    );
    const found = [...here, ...there];
    if (found.length === 0 && pin !== undefined) {
      const environmentId = EnvironmentId.make(pin);
      const pair = (yield* pairedComputers).find((known) => known.environmentId === pin);
      const at = { environmentId, label: pair?.label ?? pin };
      found.push(
        pair !== undefined && !takesWork(pair)
          ? place(at, "closed", "It takes no work from this computer.")
          : place(at, "unreachable", "Could not reach this computer."),
      );
    }
    const best = bestPlace(found);
    return {
      environmentId: best?.environmentId,
      reason:
        best !== undefined || found.length === 0
          ? null
          : found.map(({ label, reason }) => `${label}: ${reason}`).join("\n"),
      places: found.map(({ free: _free, reason: _reason, ...option }): SwarmPlace =>
        option.environmentId === best?.environmentId ? { ...option, state: "chosen" } : option,
      ),
    };
  });
  type Placement = Effect.Success<ReturnType<typeof placement>>;

  /** Where the person wants this worker, if that still can and may be decided. */
  const pinOf = Effect.fnUntraced(function* (row: SwarmStore.WorkerRow) {
    // Another computer may already have accepted it, and a shared folder is only here.
    const placed = row.environmentId !== anyMachine && row.baseCommit !== null;
    if (row.raceTarget !== null || row.task.shared === true || placed) return undefined;
    const group = yield* stored(store.swarm(row.swarmId));
    const runOn = group?.runOn ?? (yield* limits).runOn;
    return runOn === null || runOn === "any" ? undefined : runOn === hereId ? "local" : runOn;
  });

  let retryScheduled = false;
  const retry = Effect.fnUntraced(function* () {
    if (retryScheduled) return;
    retryScheduled = true;
    yield* Effect.sleep(MEMORY_RETRY).pipe(
      Effect.andThen(
        Effect.sync(() => {
          retryScheduled = false;
        }),
      ),
      Effect.andThen(wake),
      Effect.forkIn(layerScope),
    );
  });

  const confirmPeerStop = Effect.fn("Swarms.confirmPeerStop")(function* (
    row: SwarmStore.WorkerRow,
  ) {
    const parent = yield* Effect.result(threads.getThreadShell(row.parentThreadId));
    if (parent._tag === "Failure") return yield* retry();
    if (parent.success === null || parent.success.deletedAt !== null) return;
    const outcome = yield* Effect.result(
      remote.cancelSwarmLaunch(
        scopeOf(parent.success, row.workerId),
        row.environmentId,
        row.workerId,
      ),
    );
    if (outcome._tag === "Success") return yield* store.recordStop(row.workerId, STOPPED);
    yield* retry();
  });

  const reconcileStops = Effect.fn("Swarms.reconcileStops")(function* () {
    const pending = yield* store.pendingStops;
    yield* Effect.forEach(pending, confirmPeerStop, { concurrency: 4, discard: true });
  });

  const exportBranch: SwarmsShape["exportBranch"] = Effect.fn("Swarms.exportBranch")(
    function* (scope, threadId, base) {
      const owner = scope.client;
      const sender = owner?.senderThread;
      const shell = yield* shellOf(threadId);
      if (
        owner?.linked !== true ||
        sender === undefined ||
        shell?.linkOrigin?.sessionId !== owner.sessionId ||
        shell.delegatedFrom?.swarmWorker !== true ||
        shell.delegatedFrom.environmentId !== sender.environmentId ||
        shell.delegatedFrom.threadId !== sender.threadId ||
        shell.deletedAt !== null ||
        shell.worktreePath === null
      ) {
        return yield* new OrchestratorMcpFailure({
          code: "thread_not_found",
          message: "The worker's checkout could not be found.",
        });
      }
      yield* assertTargetWithinLimits(clientModeCeiling(owner), shell, owner);
      const cwd = shell.worktreePath;
      const folder = yield* taskFolders
        .find(cwd)
        .pipe(Effect.mapError(() => invalid("Could not read the worker's repositories.")));
      const checkouts = folder?.projectPath === cwd ? folder.repositories : [];
      const exclusions = (root: string) =>
        checkouts
          .map(({ worktreePath }) => path.relative(root, worktreePath))
          .filter(
            (relative) =>
              relative !== "" &&
              relative !== ".." &&
              !relative.startsWith(`..${path.sep}`) &&
              !path.isAbsolute(relative),
          )
          .map((relative) => relative.split(path.sep).join("/"));
      const root = yield* PeerBranchTransfer.stage(cwd, base, exclusions(cwd));
      const rootKey = yield* repositoryKey(cwd);
      const repositories = yield* Effect.forEach(
        checkouts,
        Effect.fnUntraced(function* (repository) {
          if (repository.worktreePath === cwd) return null;
          if (repository.baseCommit === undefined) {
            return yield* invalid(
              `The worker repository "${repository.name}" has no starting commit.`,
            );
          }
          const bundle = yield* PeerBranchTransfer.stage(
            repository.worktreePath,
            repository.baseCommit,
            exclusions(repository.worktreePath),
          );
          if (bundle.commit === repository.baseCommit) return { uncommitted: bundle.uncommitted };
          const key = yield* repositoryKey(repository.worktreePath);
          if (key === undefined) {
            return yield* invalid(
              `The worker repository "${repository.name}" has no repository identity.`,
            );
          }
          return { uncommitted: bundle.uncommitted, nested: { ...bundle, repositoryKey: key } };
        }),
        { concurrency: 4 },
      );
      const nested = repositories.flatMap((entry) =>
        entry?.nested === undefined ? [] : [entry.nested],
      );
      const uncommitted =
        root.uncommitted === true || repositories.some((entry) => entry?.uncommitted === true);
      return {
        ...root,
        ...(uncommitted ? { uncommitted: true as const } : {}),
        ...(rootKey === undefined ? {} : { repositoryKey: rootKey }),
        ...(nested.length === 0 ? {} : { repositories: nested }),
      };
    },
  );

  const reconcileResults = Effect.fn("Swarms.reconcileResults")(function* () {
    const pending = yield* store.pendingResults(hereId);
    for (const row of pending) {
      const saved = yield* Effect.result(
        Effect.gen(function* () {
          const parent = yield* shellOf(row.parentThreadId);
          if (
            parent === null ||
            parent.deletedAt !== null ||
            row.threadId === null ||
            row.baseCommit === null
          ) {
            return yield* invalid("The lead chat or worker is gone.");
          }
          const project = yield* projects
            .getById(parent.projectId)
            .pipe(Effect.mapError(() => invalid("The lead project could not be read.")));
          const leadProject = Option.getOrUndefined(project);
          if (leadProject === undefined) return yield* invalid("The lead project was not found.");
          const { bundle } = yield* forwarding.call(
            scopeOf(parent, row.workerId),
            PeerExportBranch,
            row.environmentId,
            { action: "export-branch", threadId: row.threadId, base: row.baseCommit },
          );
          const branch = `swarm/${row.workerId}`;
          const receive = (cwd: string, commitBundle: SwarmCommitBundle) =>
            PeerBranchTransfer.receive({
              environmentId: row.environmentId,
              cwd,
              branch,
              bundle: commitBundle,
            }).pipe(Effect.provide(branchTransfer));
          const cwd = leadProject.workspaceRoot;
          if (
            bundle.repositoryKey !== undefined &&
            (yield* repositoryKey(cwd)) !== bundle.repositoryKey
          ) {
            return yield* invalid("The worker's project repository does not match the lead's.");
          }
          const destinations = new Map<string, string[]>();
          if (bundle.repositories?.length) {
            const folders = yield* projectFolders({
              workspaceRoot: cwd,
              trackedFolders: leadProject.trackedFolders ?? [],
            }).pipe(
              Effect.provideService(FileSystem.FileSystem, fs),
              Effect.provideService(Path.Path, path),
            );
            for (const folder of folders) {
              const key = yield* repositoryKey(folder.path);
              if (key === undefined) continue;
              const paths = destinations.get(key);
              if (paths === undefined) destinations.set(key, [folder.path]);
              else paths.push(folder.path);
            }
          }
          for (const nested of bundle.repositories ?? []) {
            const matches = destinations.get(nested.repositoryKey);
            if (matches?.length !== 1) {
              return yield* invalid(
                `The lead project needs one repository matching "${nested.repositoryKey}".`,
              );
            }
            yield* receive(matches[0]!, nested);
          }
          yield* receive(cwd, bundle);
          return { branch, uncommitted: bundle.uncommitted === true };
        }),
      );
      if (saved._tag === "Success") {
        yield* store.recordResult(
          row.workerId,
          row.taskId,
          saved.success.branch,
          saved.success.uncommitted ? "The worker has uncommitted changes." : null,
        );
      } else if (saved.failure.code === "orchestration_error") yield* retry();
      else yield* store.recordResult(row.workerId, row.taskId, null, saved.failure.message);
    }
  });

  const folderOf = Effect.fnUntraced(function* (thread: OrchestrationV2ThreadShell) {
    const cwd =
      thread.worktreePath ??
      Option.getOrUndefined(
        yield* projects.getById(thread.projectId).pipe(Effect.orElseSucceed(() => Option.none())),
      )?.workspaceRoot;
    if (cwd === undefined) return undefined;
    return yield* fs.realPath(cwd).pipe(Effect.orElseSucceed(() => path.resolve(cwd)));
  });

  const isPlainFolder = (cwd: string) =>
    git
      .execute({
        operation: "swarm.checkFolder",
        cwd,
        args: ["rev-parse", "--is-inside-work-tree"],
        allowNonZeroExit: true,
      })
      .pipe(
        Effect.map(({ stderr }) => stderr.includes("not a git repository")),
        Effect.orElseSucceed(() => false),
      );

  const sharedFolderBusy = Effect.fnUntraced(function* (
    parent: OrchestrationV2ThreadShell,
    open: ReadonlyArray<SwarmStore.WorkerRow>,
  ) {
    const sharedWorkers = open.filter(
      (worker) =>
        worker.environmentId === hereId && worker.state !== "queued" && worker.task.shared === true,
    );
    if (sharedWorkers.length === 0) return false;
    const cwd = yield* folderOf(parent);
    if (cwd === undefined || !(yield* isPlainFolder(cwd))) return false;
    for (const worker of sharedWorkers) {
      if (worker.threadId !== null && waitingInTurn.has(worker.threadId)) continue;
      const owner = yield* shellOf(worker.parentThreadId);
      if (owner !== null && (yield* folderOf(owner)) === cwd) return true;
    }
    return false;
  });

  const endedByGoal = Effect.fnUntraced(
    function* (parent: OrchestrationV2ThreadShell) {
      if (parent.latestRunId === null) return false;
      const { turnItems } = yield* threads.getThreadRecords(parent.id, ["turnItems"], {
        turnItemTypes: ["run_interrupt_request"],
        turnItemRunIds: [parent.latestRunId],
      });
      return turnItems.some(
        (item) => item.type === "run_interrupt_request" && isGoalStop(item.message),
      );
    },
    Effect.orElseSucceed(() => false),
  );

  const tellLead = (
    row: SwarmStore.WorkerRow,
    about: string,
    message: { readonly text: string; readonly summary: string; readonly failed: boolean },
  ) =>
    threads.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`server:${about}:${row.workerId}`),
      threadId: row.parentThreadId,
      messageId: MessageId.make(`message:${about}:${row.workerId}`),
      text: message.text,
      notification: {
        source: { kind: "delegated_task", taskIds: [] },
        outcome: message.failed ? "failed" : "updated",
        summary: message.summary,
      },
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "agent",
      creationSource: "server",
    });

  const toldLongWait = new Set<string>();
  const tellLongWait = Effect.fn("Swarms.tellLongWait")(function* (
    row: SwarmStore.WorkerRow,
    why: string | null,
  ) {
    if (row.raceTarget !== null || toldLongWait.has(row.workerId)) return;
    const waited = (yield* Clock.currentTimeMillis) - Date.parse(row.createdAt);
    if (waited < COMPUTER_WAIT_TOLD_MS) return;
    const title = titleOf(row.task);
    yield* tellLead(row, "swarm-long-wait", {
      text: `Worker ${row.workerId} ("${title}") still waits for a computer. ${why ?? ""}\nFox keeps trying. To run it elsewhere, stop this worker and start the task again without that computer.`,
      summary: `Worker "${title}" still waits for a computer`,
      failed: false,
    }).pipe(Effect.ignore({ log: true }));
    toldLongWait.add(row.workerId);
  });

  /** Files of a worker's own checkout that its branch does not have. */
  const leftUncommitted = Effect.fnUntraced(function* (row: SwarmStore.WorkerRow) {
    if (row.environmentId !== hereId || row.threadId === null || row.task.shared === true)
      return null;
    const checkout = (yield* shellOf(row.threadId))?.worktreePath;
    if (checkout == null) return null;
    const files = yield* uncommittedFiles(git, checkout);
    return files.length === 0 ? null : `The worker has uncommitted changes: ${fileList(files)}.`;
  });

  const fillPlaces = Effect.fn("Swarms.fillPlaces")(function* () {
    yield* reconcileStops();
    yield* reconcileResults();
    const waiting = new Map<string, SwarmWaitReason | SwarmWaitDetail>();
    // A place that frees up during this pass goes to the next pass, so a later task cannot take it first.
    let full = false;
    while (true) {
      const open = yield* store.open;
      activeWorkers = new Set(
        open.flatMap((row) =>
          row.state === "running" && row.threadId !== null && row.environmentId === hereId
            ? [row.threadId]
            : [],
        ),
      );
      for (const threadId of activityLines.keys()) {
        if (!activeWorkers.has(threadId)) activityLines.delete(threadId);
      }
      yield* SubscriptionRef.set(watchOutput, activeWorkers.size > 0);
      const queued = open.filter((row) => row.state === "queued");
      queuedParents = new Set(queued.map((row) => row.parentThreadId));
      const next = queued.find((row) => !waiting.has(row.workerId));
      if (next === undefined) {
        // Set only once every queued worker was looked at, or a group read meanwhile has no reason.
        waitingFor = queued.length === 0 ? null : (waiting.get(queued[0]!.workerId) ?? null);
        if (
          (waiting.size > 0 &&
            [...waiting.values()].some((reason) => reason !== "limit" && reason !== "folder")) ||
          queued.some((row) => row.environmentId !== hereId)
        ) {
          yield* retry();
        }
        return;
      }
      const parent = yield* shellOf(next.parentThreadId);
      if (
        parent === null ||
        parent.deletedAt !== null ||
        parent.archivedAt !== null ||
        (parent.latestRunStopRequested === true && !(yield* endedByGoal(parent)))
      ) {
        yield* store.dropQueuedBelow(hereId, next.parentThreadId, LEAD_STOPPED);
        yield* reconcileStops();
        continue;
      }
      const pin = yield* pinOf(next);
      const named = next.environmentId === anyMachine ? pin : (pin ?? next.environmentId);
      const chosen =
        pin !== undefined ||
        next.environmentId === anyMachine ||
        (yield* closedComputers)(next.environmentId)
          ? yield* placement(next, parent, named)
          : undefined;
      const environmentId = chosen === undefined ? next.environmentId : chosen.environmentId;
      if (chosen !== undefined && environmentId === undefined) {
        yield* store.notPlaced(next.workerId, chosen.reason, chosen.places);
        const [only] = chosen.places;
        waiting.set(
          next.workerId,
          pin === "local" && only?.state === "full"
            ? "limit"
            : pin === "local" && only?.state === "memory"
              ? "memory"
              : "machine",
        );
        if (waiting.get(next.workerId) === "machine") yield* tellLongWait(next, chosen.reason);
        continue;
      }
      if (environmentId === undefined) continue;
      const row = { ...next, environmentId };
      const reason = yield* environmentId === hereId
        ? admission.withPermits(1)(
            Effect.gen(function* () {
              const { workers } = yield* limits;
              full ||= (yield* occupied(open)) >= workers;
              if (full) return "limit" as const;
              if (row.task.shared === true && (yield* sharedFolderBusy(parent, open)))
                return "folder" as const;
              const { memory, cpu, io, disk } = yield* host.readPressure;
              if (memory === "severe") return "memory" as const;
              // The load of other programs may never end, so one worker always gets through.
              if ([cpu, io, disk].includes("severe") && (yield* occupied(open)) > 0)
                return "load" as const;
              return yield* startWorker(row, parent, chosen);
            }),
          )
        : startWorker(row, parent, chosen);
      if (reason !== undefined) waiting.set(next.workerId, reason);
      if (reason === "machine") {
        yield* tellLongWait(row, (yield* store.worker(row.workerId))?.reason ?? null);
      }
    }
  });
  // A start that has begun must be recorded, so a caller that goes away does not cut it.
  const fill = starting
    .withPermits(1)(Effect.uninterruptible(fillPlaces()))
    .pipe(Effect.ensuring(announce));

  /** Workers whose failed start the running `start` call reports itself. */
  const reportedByStart = new Set<string>();
  /** One message to the parent for workers that failed to start after it stopped looking. */
  const tellFailedStarts = Effect.fn("Swarms.tellFailedStarts")(function* () {
    for (const row of yield* store.untoldStartFailures) {
      if (reportedByStart.has(row.workerId)) continue;
      const parent = yield* shellOf(row.parentThreadId);
      if (parent !== null && parent.deletedAt === null && parent.archivedAt === null) {
        const title = titleOf(row.task);
        const told = yield* tellLead(row, "swarm-start-failed", {
          text: `Worker ${row.workerId} ("${title}") waited for a place and could not start: ${row.reason ?? "unknown reason"}`,
          summary: `Worker "${title}" could not start`,
          failed: true,
        }).pipe(Effect.result);
        if (told._tag === "Failure") {
          yield* Effect.logWarning("telling a lead about a failed start failed", {
            workerId: row.workerId,
            cause: told.failure,
          });
          yield* retry();
          continue;
        }
      }
      yield* store.told([row.workerId]);
    }
  });

  const recordTask = Effect.fnUntraced(function* (
    row: SwarmStore.WorkerRow,
    task: OrchestrationV2Subagent,
  ) {
    const ended = endedStateOf(task.status);
    if (ended === undefined) {
      if (row.state !== "running" && row.state !== "starting") {
        yield* store.resumed(row.workerId, task.id);
      }
      return;
    }
    if (row.taskId === null || row.taskId === task.id) {
      yield* store.ended(
        row.workerId,
        ended,
        ended === "failed" ? task.result : yield* leftUncommitted(row),
      );
      if (row.raceTarget !== null && ended === "done") yield* wakeChecks;
    }
  });

  const follow = Effect.fnUntraced(
    function* (event: OrchestrationV2DomainEvent) {
      if (
        event.type === "thread.archived" ||
        event.type === "thread.unarchived" ||
        event.type === "thread.deleted"
      ) {
        if (
          (yield* store.swarmsOf(hereId, event.threadId)).some(
            ({ race, leadThreadId }) => race !== null && leadThreadId === event.threadId,
          )
        )
          yield* announce;
        return;
      }
      if (event.type === "subagent.updated") {
        const task = event.payload;
        if (task.origin !== "app_owned") return;
        const childThreadId = task.remoteChild?.threadId ?? task.childThreadId;
        if (childThreadId === null) return;
        const row = yield* store.workerOnThread(
          task.remoteChild?.environmentId ?? hereId,
          childThreadId,
        );
        if (row === undefined) return;
        yield* recordTask(row, task);
        yield* wake;
        return;
      }
      if (event.type === "turn-item.updated") {
        if (
          event.payload.type === "approval_request" ||
          event.payload.type === "user_input_request"
        ) {
          if ((yield* store.workerOnThread(hereId, event.threadId)) !== undefined) yield* announce;
          return;
        }
        if (event.payload.type !== "run_interrupt_request" || isGoalStop(event.payload.message)) {
          return;
        }
        const dropped = yield* store.dropQueuedBelow(hereId, event.threadId, LEAD_STOPPED);
        if (dropped.length > 0) {
          yield* announce;
          yield* wake;
        }
        return;
      }
      if (
        event.type === "run.updated" &&
        (event.payload.manualContinuationOfRunId !== undefined ||
          event.payload.status === "failed" ||
          event.payload.status === "interrupted")
      ) {
        const worker = yield* store.workerOnThread(hereId, event.threadId);
        if (
          worker !== undefined &&
          (worker.raceTarget !== null || event.payload.manualContinuationOfRunId !== undefined)
        ) {
          yield* announce;
        }
      }
      if (event.type === "runtime-request.updated") return yield* announce;
      if (
        event.type === "message.updated" &&
        event.payload.role === "user" &&
        event.payload.createdBy === "user"
      ) {
        if (
          (yield* store.swarmsOf(hereId, event.threadId)).some((group) => group.race?.kept != null)
        ) {
          yield* announce;
        }
      }
      if (
        event.type === "message.updated" &&
        event.payload.notification?.source.kind === "delegated_task" &&
        event.payload.notification.outcome === "updated"
      ) {
        yield* Cache.invalidateAll(peerThread);
        return yield* announce;
      }
      // A worker that ended its turn to wait for its own workers has given its place up.
      if (event.type === "run.updated" || queuedParents.has(event.threadId)) {
        if (queuedParents.size > 0) yield* wake;
      }
    },
    (effect, event) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("following an agent group failed", { threadId: event.threadId, cause }),
        ),
      ),
  );

  /** What ended while the server was down, or between a write there and the write here. */
  const catchUp = Effect.fn("Swarms.catchUp")(function* () {
    yield* store.requeueCutStarts;
    for (const row of yield* store.open) {
      if (row.state !== "running" || row.taskId === null || row.threadId === null) continue;
      const { subagents } = yield* threads.getThreadRecords(row.parentThreadId, ["subagents"], {
        subagentIds: [row.taskId],
      });
      const task = subagents[0];
      if (task === undefined) yield* store.ended(row.workerId, "stopped", "Its chat was deleted.");
      else yield* recordTask(row, task);
    }
  });

  yield* forkParked(
    Stream.runForEach(threads.streamReactorEvents("withTurnItems"), follow).pipe(
      Effect.catchCause((cause) => Effect.logWarning("agent group events ended", { cause })),
    ),
  );
  yield* forkParked(
    catchUp().pipe(
      Effect.andThen(wakeChecks),
      Effect.catchCause((cause) =>
        Effect.logWarning("agent groups could not catch up after a restart", { cause }),
      ),
      Effect.andThen(wake),
      Effect.andThen(
        Effect.forever(
          Queue.take(wakes).pipe(
            Effect.andThen(fill),
            Effect.andThen(tellFailedStarts()),
            Effect.catchCause((cause) =>
              Effect.logWarning("starting waiting workers failed", { cause }),
            ),
          ),
        ),
      ),
    ),
  );
  yield* forkParked(
    Stream.runForEach(settings.streamChanges, () => (queuedParents.size > 0 ? wake : Effect.void)),
  );
  yield* forkParked(
    Stream.fromPubSub(yield* links.reachabilityChanges).pipe(
      Stream.runForEach(() => Effect.andThen(PubSub.publish(outputChanged, undefined), wake)),
    ),
  );

  /** Another computer sends no word when its worker starts to wait for an approval. */
  const peerRequests = new Map<string, string>();
  const lookForPeerRequests = Effect.fn("Swarms.lookForPeerRequests")(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    const version = yield* store.remoteRunning.version;
    const remote = (yield* store.open).filter(
      (row) => row.environmentId !== hereId && row.state === "running",
    );
    if (remote.length === 0) yield* store.remoteRunning.record(version, Infinity, nowMs);
    const reads = yield* Effect.forEach(
      remote,
      (row) => Effect.map(readPeer(row), (read) => ({ workerId: row.workerId, read })),
      { concurrency: 4 },
    );
    let news = false;
    for (const { workerId, read } of reads) {
      const request =
        read === null ? "no answer" : (read.thread.pendingRuntimeRequest?.id ?? "none");
      if (request !== (peerRequests.get(workerId) ?? "none")) news = true;
      peerRequests.set(workerId, request);
    }
    const open = new Set(remote.map(({ workerId }) => workerId));
    for (const workerId of peerRequests.keys()) {
      if (!open.has(workerId)) peerRequests.delete(workerId);
    }
    if (news) yield* announce;
  });
  yield* forkParked(
    Clock.currentTimeMillis.pipe(
      Effect.flatMap(store.remoteRunning.isIdle),
      Effect.flatMap((idle) => (idle ? Effect.void : lookForPeerRequests())),
      Effect.catchCause((cause) =>
        Effect.logWarning("looking for waiting workers on other computers failed", { cause }),
      ),
      Effect.andThen(Effect.sleep("5 seconds")),
      Effect.forever,
    ),
  );

  if (guard !== undefined) {
    const automaticClashAlerts = settings.getSettings.pipe(
      Effect.map(({ swarmTellClashes }) => swarmTellClashes),
      Effect.orElseSucceed(() => false),
    );
    const guardChanges = yield* guard.changes;
    const episodes = new Map<
      string,
      {
        id: string;
        firstClashId: string;
        delivered: Set<ThreadId>;
      }
    >();
    const endedEpisodes = new Set<string>();
    const leadFinished = threads.streamReactorEvents("withTurnItems").pipe(
      Stream.filter((event) => event.type === "run.updated" && event.payload.completedAt !== null),
      Stream.as(undefined),
    );
    yield* forkParked(
      Stream.merge(guardChanges, leadFinished).pipe(
        Stream.prepend([undefined]),
        Stream.runForEach(() =>
          Effect.gen(function* () {
            const { clashes } = yield* guard.snapshot;
            const present = new Set(clashes.map(clashEpisode));
            for (const [key, entry] of episodes) {
              if (present.has(key)) continue;
              episodes.delete(key);
              if (entry.delivered.size === 0) continue;
              endedEpisodes.add(entry.firstClashId);
              if (endedEpisodes.size > 256)
                endedEpisodes.delete(endedEpisodes.values().next().value!);
            }
            if (!(yield* automaticClashAlerts)) return;
            const races = yield* store.raceMemberships(hereId);
            for (const candidate of clashes) {
              const clash = visibleClash(races, candidate);
              if (clash === null) continue;
              const episode = clashEpisode(clash);
              const entry = episodes.get(episode) ?? {
                id: endedEpisodes.has(clash.id)
                  ? `${clash.id}:${yield* random.uuidV4()}`
                  : clash.id,
                firstClashId: clash.id,
                delivered: new Set<ThreadId>(),
              };
              episodes.set(episode, entry);
              const owners = yield* clashWorkers(store, hereId, clash);
              const workers = owners.filter((worker) => worker !== undefined);
              const leads = new Set(workers.map(({ parentThreadId }) => parentThreadId));
              for (const groupId of new Set(workers.map(({ swarmId }) => swarmId))) {
                const group = yield* store.swarm(groupId);
                if (group !== undefined) leads.add(group.leadThreadId);
              }
              for (const threadId of leads) {
                if (entry.delivered.has(threadId)) continue;
                const lead = yield* shellOf(threadId);
                if (
                  lead === null ||
                  lead.deletedAt !== null ||
                  lead.archivedAt !== null ||
                  lead.activeRunId !== null ||
                  lead.handoffBlocked
                )
                  continue;
                const key = `server:swarm-clash:${threadId}:${entry.id}`;
                const commandId = CommandId.make(key);
                if (yield* threads.hasAcceptedReceipt(commandId)) {
                  entry.delivered.add(threadId);
                  continue;
                }
                const text = swarmClashText(clash);
                yield* threads
                  .dispatch({
                    type: "message.dispatch",
                    commandId,
                    threadId,
                    messageId: MessageId.make(key),
                    text,
                    notification: {
                      source: { kind: "delegated_task", taskIds: [] },
                      outcome: "updated",
                      summary: text,
                    },
                    attachments: [],
                    dispatchMode: { type: "queue_after_active" },
                    createdBy: "agent",
                    creationSource: "server",
                  })
                  .pipe(
                    Effect.provideService(IdleMessageDelivery, {
                      commandId,
                      current: guard.refresh.pipe(
                        Effect.flatMap((fresh) =>
                          fresh
                            ? Effect.map(
                                Effect.zip(automaticClashAlerts, guard.snapshot),
                                ([enabled, { clashes }]) =>
                                  enabled && clashes.some(({ id }) => id === clash.id),
                              )
                            : Effect.succeed(false),
                        ),
                      ),
                    }),
                    Effect.tap(() => Effect.sync(() => void entry.delivered.add(threadId))),
                    Effect.catch((error) =>
                      error._tag === "OrchestratorDispatchError" &&
                      isIdleMessageNotReady(error.cause)
                        ? Effect.void
                        : Effect.logWarning("Could not send a clash to the lead", {
                            threadId,
                            error,
                          }),
                    ),
                  );
              }
            }
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Could not deliver a group clash", { cause }),
            ),
          ),
        ),
      ),
    );
  }

  const requireSwarm = Effect.fnUntraced(function* (scope: McpInvocationScope, swarmId?: string) {
    const caller = scope.thread?.threadId;
    const swarm =
      swarmId !== undefined
        ? yield* stored(store.swarm(swarmId))
        : caller === undefined
          ? undefined
          : (yield* stored(store.swarmsOf(hereId, caller)))[0];
    if (swarm === undefined) {
      return yield* invalid(
        swarmId === undefined ? "This chat has no agent group yet." : `No agent group ${swarmId}.`,
      );
    }
    const rows = yield* stored(store.workersOf(swarm.swarmId));
    const role =
      caller === undefined || caller === swarm.leadThreadId
        ? ("lead" as const)
        : rows.some((row) => row.environmentId === hereId && row.threadId === caller)
          ? ("worker" as const)
          : undefined;
    if (role === undefined) return yield* invalid(`No agent group ${swarm.swarmId} in this chat.`);
    return { swarm, rows, role, caller };
  });

  /** Only the lead, the worker that started it, or the person may steer a worker. */
  const requireWorker = Effect.fnUntraced(function* (scope: McpInvocationScope, workerId: string) {
    const row = yield* stored(store.worker(workerId));
    const caller = scope.thread?.threadId;
    if (row !== undefined) {
      if (caller === undefined || row.parentThreadId === caller) return row;
      if ((yield* stored(store.swarm(row.swarmId)))?.leadThreadId === caller) return row;
    }
    return yield* invalid(`No worker ${workerId} of this chat.`);
  });

  const resultOf = Effect.fnUntraced(function* (
    scope: McpInvocationScope,
    row: SwarmStore.WorkerRow,
  ) {
    if (row.taskId === null) return null;
    const parent = yield* shellOf(row.parentThreadId);
    if (parent === null) return null;
    // Reading a result as the parent delivers it, so the parent is not woken by it again.
    const task = yield* scope.thread?.threadId === row.parentThreadId
      ? orchestrator.taskStatus(scope, row.taskId)
      : orchestrator.peekTask(scopeOf(parent, row.workerId), row.taskId);
    return task.summary;
  });

  const start: SwarmsShape["start"] = Effect.fn("Swarms.start")(function* (scope, input) {
    const lead = yield* shellOf(input.leadThreadId);
    if (lead === null || lead.deletedAt !== null || lead.archivedAt !== null) {
      return yield* invalid(`Chat ${input.leadThreadId} was not found, or is archived.`);
    }
    if (lead.latestRunId === null && input.race === undefined) {
      return yield* invalid("Send this chat a message first. Its agent leads the group.");
    }
    const { depth: deepest } = yield* limits;
    const depth = (yield* depthOf(lead.id)) + 1;
    if (depth > deepest) {
      return yield* invalid(
        `Workers here may go ${deepest} deep, and this agent is a worker at depth ${depth - 1}. Do the task yourself.`,
      );
    }
    const named = input.tasks.some(
      ({ machine }) =>
        machine !== undefined && machine !== "any" && machine !== "local" && machine !== hereId,
    );
    const paired = named
      ? yield* links.names.pipe(Effect.mapError((error) => invalid(error.message)))
      : [];
    const machine = yield* localMachine;
    const cwd = yield* folderOf(lead);
    const plainFolder =
      cwd !== undefined &&
      input.tasks.some(({ shared }) => shared !== true) &&
      (yield* isPlainFolder(cwd)) &&
      (yield* taskFolders.plan({ projectId: lead.projectId }).pipe(
        Effect.map((plan) => plan === null),
        Effect.orElseSucceed(() => false),
      ));
    const origin = {
      ...(input.startedByUser === true ? { startedByUser: true as const } : {}),
      ...(scope.thread?.threadId === lead.id ? { startedByAgent: true as const } : {}),
    };
    const sharesWorkers = (yield* workerComputers).size > 0;
    const closed = yield* closedComputers;
    const added = yield* Effect.forEach(
      input.tasks,
      Effect.fnUntraced(function* (task, index) {
        const agent = input.race?.agents[index];
        const name = input.race === undefined ? task.machine : "local";
        const open = name === "any" || (name === undefined && sharesWorkers && !task.shared);
        let environmentId = open && !plainFolder ? anyMachine : hereId;
        if (name !== undefined && name !== "any" && name !== "local" && name !== hereId) {
          const matches = paired.filter(
            ({ label, environmentId }) => label === name || environmentId === name,
          );
          if (matches.length === 0) return yield* invalid(`No paired computer named "${name}".`);
          if (matches.length > 1)
            return yield* invalid(`Several machines are named "${name}". Use the machine id.`);
          if (task.shared === true)
            return yield* invalid("Workers on paired computers need their own folder copy.");
          if (plainFolder) {
            return yield* invalid(
              "Workers on paired computers need Git. Run the group here to share this folder.",
            );
          }
          environmentId = matches[0]!.environmentId;
          if (closed(environmentId)) {
            return yield* invalid(
              `This computer sends no work to ${matches[0]!.label}. Its person can change that under Paired computers.`,
            );
          }
        }
        if (environmentId === hereId && task.system !== undefined && task.system !== machine.os) {
          return yield* invalid(
            `This machine runs ${machine.os}, but the worker needs ${task.system}.`,
          );
        }
        return {
          workerId: `worker-${yield* random.uuidV4()}`,
          parentThreadId: lead.id,
          depth,
          environmentId,
          task:
            plainFolder && task.shared === undefined
              ? { ...task, ...origin, shared: true, machine: "local" as const }
              : { ...task, ...origin },
          ...(agent === undefined
            ? {}
            : {
                raceTarget: {
                  providerInstanceId: agent.instanceId,
                  model: agent.model,
                  ...(agent.effort
                    ? {
                        effort: agent.effort,
                        options: [{ id: agent.effort.id, value: agent.effort.value }],
                      }
                    : {}),
                },
              }),
        };
      }),
    );
    const candidateId = input.race?.swarmId ?? `swarm-${yield* random.uuidV4()}`;
    if (input.race !== undefined) {
      const { id, task, attachments, context } = input.race.prompt;
      yield* ThreadMessageIntake.dispatchCommand(
        {
          type: "message.dispatch",
          commandId: CommandId.make(candidateId),
          threadId: lead.id,
          messageId: id,
          text: task,
          attachments: attachments ?? [],
          ...(context === undefined ? {} : { context }),
          dispatchMode: { type: "start_immediately" },
          racePrompt: true,
          createdBy: "user",
          creationSource: "web",
        },
        { managesProviders: false },
      ).pipe(
        Effect.provide(messageIntake),
        Effect.mapError((error) => invalid(error.message)),
      );
    }
    const swarmId = yield* starting.withPermits(1)(
      Effect.gen(function* () {
        const asWorker = yield* stored(store.workerOnThread(hereId, lead.id));
        const workerGroup =
          asWorker === undefined ? undefined : yield* stored(store.swarm(asWorker.swarmId));
        const latest = (yield* stored(store.swarmsOf(hereId, lead.id))).find(
          (group) => group.race === null,
        );
        const joins =
          input.race !== undefined
            ? undefined
            : workerGroup?.race === null
              ? workerGroup.swarmId
              : latest !== undefined &&
                  latest.race === null &&
                  latest.stoppedAt === null &&
                  (yield* stored(store.workersOf(latest.swarmId))).some(
                    (row) => row.endedAt === null,
                  )
                ? latest.swarmId
                : undefined;
        const swarmId = joins ?? candidateId;
        const existing =
          input.race?.swarmId === undefined ? undefined : yield* stored(store.swarm(swarmId));
        if (joins === undefined && existing === undefined) {
          yield* stored(
            store.addSwarm({
              swarmId,
              leadThreadId: lead.id,
              title: input.title ?? lead.title,
              ...(input.race === undefined
                ? {}
                : {
                    race: {
                      base: input.race.base,
                      snapshot: true,
                      messageId: input.race.prompt.id,
                      kept: null,
                      undone: false,
                    },
                  }),
            }),
          );
        }
        for (const { workerId } of added) reportedByStart.add(workerId);
        yield* stored(store.addWorkers(added.map((worker) => ({ ...worker, swarmId }))));
        return swarmId;
      }),
    );
    const ids = new Set(added.map((worker) => worker.workerId));
    return yield* Effect.gen(function* () {
      yield* stored(fill);
      const { swarm, rows } = yield* requireSwarm({ ...scope, thread: undefined }, swarmId);
      const own = rows.filter((row) => ids.has(row.workerId));
      yield* stored(
        store.told(own.filter((row) => row.state === "failed").map((row) => row.workerId)),
      );
      return yield* swarmView(swarm, own);
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          for (const id of ids) reportedByStart.delete(id);
        }),
      ),
    );
  });

  const missingInCopies: SwarmsShape["missingInCopies"] = Effect.fn("Swarms.missingInCopies")(
    function* (leadThreadId) {
      const lead = yield* shellOf(leadThreadId);
      const cwd = lead === null ? undefined : yield* folderOf(lead);
      return cwd === undefined ? null : missingInCopy(yield* uncommittedFiles(git, cwd));
    },
  );

  const sendWorker = Effect.fnUntraced(function* (
    scope: McpInvocationScope,
    row: SwarmStore.WorkerRow,
    message: string,
    mode: "auto" | "queue",
  ) {
    if (row.pendingStop) return yield* invalid("Stop not confirmed");
    if (row.state === "queued") {
      const task = `${row.task.task}\n\n${message}`;
      if (task.length > TASK_KEPT) return yield* invalid("The task would be too long.");
      if (yield* stored(store.setTask(row.workerId, { ...row.task, task }))) {
        return yield* view({ ...row, task: { ...row.task, task } });
      }
    }
    if (row.threadId === null) {
      return yield* invalid(
        row.state === "starting"
          ? "This worker is starting. Try again in a moment."
          : "This worker never started. Start a new one.",
      );
    }
    const input = { threadId: row.threadId, message, mode };
    if (row.environmentId === hereId) {
      yield* orchestrator.sendToThread(scope, input);
    } else {
      const parent = yield* shellOf(row.parentThreadId);
      if (parent === null) return yield* invalid("The worker's lead chat was not found.");
      const there = scopeOf(parent, row.workerId);
      const sent = yield* forwarding.call(
        there,
        OrchestratorToolkit.tools.t3_thread_send,
        row.environmentId,
        input,
      );
      yield* remote.followUp(there, row.environmentId, input, sent);
    }
    return yield* view((yield* stored(store.worker(row.workerId))) ?? row);
  });

  const send: SwarmsShape["send"] = Effect.fn("Swarms.send")(function* (scope, input) {
    return yield* starting
      .withPermits(1)(
        Effect.flatMap(requireWorker(scope, input.workerId), (row) =>
          sendWorker(scope, row, input.message, "auto"),
        ),
      )
      .pipe(Effect.ensuring(announce));
  });

  const sendAll: SwarmsShape["sendAll"] = Effect.fn("Swarms.sendAll")(function* (scope, input) {
    return yield* starting
      .withPermits(1)(
        Effect.gen(function* () {
          const { rows, role } = yield* requireSwarm(scope, input.swarmId);
          if (role !== "lead") return yield* invalid("Only the lead can message the whole group.");
          const workers: SwarmWorker[] = [];
          const failures: SwarmSendFailure[] = [];
          for (const row of rows) {
            if (row.endedAt !== null) continue;
            const sent = yield* Effect.result(
              Effect.gen(function* () {
                const current = yield* stored(store.worker(row.workerId));
                if (current === undefined || current.endedAt !== null) return null;
                return yield* sendWorker(scope, current, input.message, "queue");
              }),
            );
            if (sent._tag === "Failure")
              failures.push({ workerId: row.workerId, reason: sent.failure.message });
            else if (sent.success !== null) workers.push(sent.success);
          }
          return { workers, failures };
        }),
      )
      .pipe(Effect.ensuring(announce));
  });

  const wait: SwarmsShape["wait"] = Effect.fn("Swarms.wait")(function* (scope, input) {
    const { swarm, caller } = yield* requireSwarm(scope, input.swarmId);
    const look = Effect.gen(function* () {
      const rows = (yield* stored(store.workersOf(swarm.swarmId))).filter(
        (row) => caller === undefined || row.parentThreadId === caller,
      );
      const now = yield* swarmView(swarm, rows);
      const awaitingBranch = new Set(
        rows
          .filter(
            (row) => row.environmentId !== hereId && row.state === "done" && !row.resultChecked,
          )
          .map((row) => row.workerId),
      );
      const told = new Set(rows.filter((row) => row.told).map((row) => row.workerId));
      const ready = (worker: SwarmWorker) =>
        isSettled(worker) && !awaitingBranch.has(worker.workerId);
      const news = now.workers.filter(
        (worker) =>
          ready(worker) &&
          ((worker.state === "blocked" && worker.endedAt === null) || !told.has(worker.workerId)),
      );
      const settled = now.workers.every(ready);
      return {
        now,
        rows,
        news,
        settled,
        ready: settled || (input.until === "any" && news.length > 0),
      };
    });
    const looked = yield* Effect.scoped(
      Effect.gen(function* () {
        // Subscribed before the first look, so a change between the two is not missed.
        const changes = yield* PubSub.subscribe(changed);
        const first = yield* look;
        if (first.ready) return Option.some(first);
        if (caller !== undefined) {
          yield* Effect.acquireRelease(
            Effect.sync(() => waitingInTurn.set(caller, (waitingInTurn.get(caller) ?? 0) + 1)),
            () =>
              Effect.sync(() => {
                const left = (waitingInTurn.get(caller) ?? 1) - 1;
                if (left > 0) waitingInTurn.set(caller, left);
                else waitingInTurn.delete(caller);
              }),
          );
          yield* wake;
        }
        return yield* Stream.fromSubscription(changes).pipe(
          Stream.mapEffect(() => look),
          Stream.filter(({ ready }) => ready),
          Stream.runHead,
          Effect.timeoutOption(WAIT_MAX),
          Effect.map(Option.flatten),
        );
      }),
    );
    const { now, rows, news } = Option.isSome(looked) ? looked.value : yield* look;
    const ended = new Set(
      news.filter(({ endedAt }) => endedAt !== null).map((worker) => worker.workerId),
    );
    const results = yield* Effect.forEach(
      rows.filter((row) => ended.has(row.workerId)),
      (row) =>
        resultOf(scope, row).pipe(
          Effect.map((text) =>
            text === null
              ? []
              : [
                  {
                    workerId: row.workerId,
                    text: shortResult(text),
                    cut: text.length > WAIT_RESULT_KEPT,
                  },
                ],
          ),
        ),
      { concurrency: 4 },
    );
    if (caller !== undefined) yield* stored(store.told([...ended]));
    return { swarm: now, results: results.flat(), timedOut: Option.isNone(looked) };
  });

  const read: SwarmsShape["read"] = Effect.fn("Swarms.read")(function* (scope, workerId) {
    const row = yield* requireWorker(scope, workerId);
    const worker = yield* view(row, scope.thread === undefined);
    const ended = worker.endedAt !== null;
    const result = ended ? yield* resultOf(scope, row) : null;
    if (
      ended &&
      (row.environmentId === hereId || row.state !== "done" || row.resultChecked) &&
      scope.thread?.threadId === row.parentThreadId
    ) {
      yield* stored(store.told([workerId]));
    }
    return { worker, result };
  });

  const list: SwarmsShape["list"] = Effect.fn("Swarms.list")(function* (
    scope,
    threadId,
    { racesOnly = false, includeActivity = true } = {},
  ) {
    const of = scope.thread?.threadId ?? threadId;
    const swarms = yield* stored(of === undefined ? store.recent : store.swarmsOf(hereId, of));
    const running = racesOnly ? 0 : yield* stored(Effect.flatMap(store.open, occupied));
    return {
      swarms: yield* Effect.forEach(
        racesOnly
          ? swarms.filter((swarm) => swarm.race !== null && swarm.leadThreadId === of)
          : swarms,
        (swarm) =>
          Effect.flatMap(stored(store.workersOf(swarm.swarmId)), (rows) =>
            swarmView(
              swarm,
              rows,
              !racesOnly && includeActivity && scope.thread === undefined,
              !racesOnly,
            ),
          ),
      ),
      running,
      limit: racesOnly ? 0 : (yield* limits).workers,
      ...(racesOnly || scope.thread !== undefined
        ? {}
        : {
            computers: (yield* pairedComputers)
              .filter(takesWork)
              .map(({ environmentId, label }) => ({ environmentId, label })),
          }),
    };
  });

  const setRunOn: SwarmsShape["setRunOn"] = Effect.fn("Swarms.setRunOn")(
    function* (swarmId, runOn) {
      const known = new Set<string>(["any", "local", ...(yield* workerComputers)]);
      if (runOn !== null && !known.has(runOn)) {
        return yield* invalid("That computer takes no workers from this one.");
      }
      if ((yield* stored(store.swarm(swarmId))) === undefined) {
        return yield* invalid(`No agent group ${swarmId}.`);
      }
      yield* stored(store.setRunOn(swarmId, runOn));
      yield* announce;
      yield* wake;
    },
  );

  const stopRunning = Effect.fnUntraced(function* (row: SwarmStore.WorkerRow) {
    if (row.environmentId !== hereId) {
      yield* stored(store.requestStop(row.workerId));
      return yield* stored(confirmPeerStop(row));
    }
    const parent = yield* shellOf(row.parentThreadId);
    if (row.taskId === null || parent === null) return;
    yield* orchestrator.cancelTask(scopeOf(parent, row.workerId), {
      taskId: row.taskId,
      reason: STOPPED,
    });
    yield* stored(store.ended(row.workerId, "stopped", STOPPED));
    yield* stored(store.told([row.workerId]));
  });

  const stop: SwarmsShape["stop"] = Effect.fn("Swarms.stop")(function* (scope, input) {
    if (input.workerId !== undefined) {
      const row = yield* requireWorker(scope, input.workerId);
      // Under the start lock, so a worker is either still queued or has its task.
      yield* starting.withPermits(1)(
        Effect.gen(function* () {
          const current = (yield* stored(store.worker(row.workerId))) ?? row;
          if (current.environmentId === hereId && current.threadId !== null) {
            yield* stored(store.dropQueuedBelow(hereId, current.threadId, STOPPED));
          }
          if (current.state === "queued") {
            yield* stored(store.stopQueued(hereId, current.workerId, STOPPED));
          } else if (
            current.state === "running" ||
            (current.state === "failed" &&
              current.environmentId !== hereId &&
              current.threadId !== null)
          )
            yield* stopRunning(current);
        }),
      );
      yield* wake;
      yield* announce;
      const { swarm, rows } = yield* requireSwarm({ ...scope, thread: undefined }, row.swarmId);
      return yield* swarmView(
        swarm,
        rows.filter((other) => other.workerId === row.workerId),
      );
    }
    const { swarm, role } = yield* requireSwarm(scope, input.swarmId);
    if (role !== "lead") {
      return yield* invalid("Only the group's lead can stop it. Pass `worker` to stop your own.");
    }
    const failures = yield* starting.withPermits(1)(
      Effect.gen(function* () {
        yield* stored(store.stopSwarm(hereId, swarm.swarmId, STOPPED));
        const running = (yield* stored(store.workersOf(swarm.swarmId)))
          .filter((row) => row.state === "running")
          .toSorted((a, b) => a.depth - b.depth);
        return yield* Effect.forEach(running, (row) =>
          stopRunning(row).pipe(
            Effect.as([]),
            Effect.catch((error) => Effect.succeed([`${titleOf(row.task)}: ${error.message}`])),
          ),
        );
      }),
    );
    yield* wake;
    yield* announce;
    if (failures.flat().length > 0) {
      return yield* new OrchestratorMcpFailure({
        code: "task_not_cancellable",
        message: `Waiting workers were dropped, but these still run. ${failures.flat().join(" ")}`,
      });
    }
    const after = yield* requireSwarm({ ...scope, thread: undefined }, swarm.swarmId);
    return yield* swarmView(after.swarm, after.rows);
  });

  const raceStart: SwarmsShape["raceStart"] = Effect.fn("Swarms.raceStart")(
    function* (scope, input) {
      if (fox === undefined) return yield* invalid("Racing is unavailable on this server.");
      if (input.createThread !== undefined) {
        if (scope.thread !== undefined)
          return yield* invalid("Only a client can start a new race chat.");
        // Without this check a refused race leaves an empty chat behind.
        yield* fox.resolve({ projectId: input.createThread.projectId }).pipe(
          Effect.mapError(() => invalid("Open a Git project to start a race.")),
          Effect.flatMap(raceGit.rootOf),
        );
        const commandId = CommandId.make(`race:chat:${input.leadThreadId}`);
        const { group, ...createThread } = input.createThread;
        const workspaceStrategy = yield* launch
          .resolveClientWorkspaceStrategy({
            ...createThread,
            commandId,
            threadId: input.leadThreadId,
          })
          .pipe(Effect.mapError((error) => invalid(error.message)));
        yield* launch
          .launch({
            ...createThread,
            ...(group === undefined ? {} : { group }),
            commandId,
            threadId: input.leadThreadId,
            workspaceStrategy,
            createdBy: "user",
            creationSource: "web",
          })
          .pipe(Effect.mapError((error) => invalid(error.message)));
      }
      yield* setup.awaitWorkspaceRelease(input.leadThreadId);
      const workspaceFailure = yield* setup.workspaceFailure(input.leadThreadId);
      if (workspaceFailure !== null) return yield* invalid(workspaceFailure);
      const lead = yield* shellOf(input.leadThreadId);
      if (lead === null || lead.deletedAt !== null || lead.archivedAt !== null)
        return yield* invalid("Open a project chat to start a race.");
      const swarmId =
        input.messageId !== undefined
          ? `race:${lead.id}:${input.messageId}`
          : input.createThread !== undefined || lead.latestRunId === null
            ? `race:first:${lead.id}`
            : `race:${lead.id}:${yield* random.uuidV4()}`;
      const existing = yield* stored(store.swarm(swarmId));
      if (existing !== undefined) {
        const rows = yield* stored(store.workersOf(existing.swarmId));
        if (rows.length > 0) return yield* swarmView(existing, rows);
      }
      if (lead.activeRunId !== null)
        return yield* invalid("Wait for this chat to finish before starting a race.");
      const cwd = yield* fox
        .resolve({ projectId: lead.projectId, threadId: lead.id })
        .pipe(Effect.mapError(() => invalid("Open a Git project to start a race.")));
      const base = existing?.race?.base ?? (yield* raceGit.start(cwd, lead.id, swarmId));
      const catalog = yield* providers.getProviders;
      return yield* start(scope, {
        leadThreadId: lead.id,
        title: raceTitle(input.task),
        tasks: input.agents.map(({ instanceId, model }) => ({
          task: input.task,
          model,
          title:
            catalog
              .find((entry) => entry.instanceId === instanceId)
              ?.models.find((entry) => entry.slug === model)?.name ?? model,
        })),
        race: {
          base,
          agents: input.agents,
          swarmId,
          prompt: {
            id: input.messageId ?? MessageId.make(`message:${swarmId}`),
            task: input.task,
            attachments: input.attachments,
            context: input.context,
          },
        },
      });
    },
    (effect) => raceLock.withPermits(1)(effect),
  );

  const measureRace = Effect.fn("Swarms.measureRace")(function* (row: SwarmStore.WorkerRow) {
    const cwd = row.threadId === null ? null : (yield* shellOf(row.threadId))?.worktreePath;
    if (cwd == null) return yield* store.raceResult(row.workerId, null);
    const result = yield* withWorkspaceLease(
      cwd,
      Effect.gen(function* () {
        const group = yield* store.swarm(row.swarmId);
        const child = yield* shellOf(row.threadId!);
        if (
          group?.race == null ||
          group.stoppedAt !== null ||
          child?.worktreePath !== cwd ||
          child.activeRunId !== null
        )
          return null;
        const { base } = group.race;
        const { tree, files, lines } = yield* raceGit.snapshot(cwd, base);
        const recorded =
          child.latestRunId === null
            ? undefined
            : yield* threads
                .getThreadRecords(child.id, ["runs", "turnItems"], {
                  runIds: [child.latestRunId],
                })
                .pipe(
                  Effect.map(({ runs, turnItems }) => {
                    const run = runs.find(({ id }) => id === child.latestRunId);
                    if (run?.status !== "completed" || run.completedAt === null) return undefined;
                    return recordedRaceChecks(
                      turnItems.filter(({ runId }) => runId === run.id),
                      cwd,
                      run.completedAt,
                    );
                  }),
                );
        const { evidence: checks, checkOutput } = yield* checkRaceResult(
          fox,
          cwd,
          base,
          recorded,
          files,
          child.runtimeMode === "full-access",
        );
        const finalTree =
          recorded === undefined && checks.checkCommands !== undefined
            ? yield* raceGit.treeOf(cwd)
            : tree;
        const evidence =
          finalTree === tree
            ? checks
            : {
                ...checks,
                checks: "unavailable" as const,
                failedChecks: [],
                checkReason: "checkout-changed" as const,
              };
        return {
          tree,
          evidence: { files, lines, ...evidence },
          ...(checkOutput === undefined ? {} : { checkOutput }),
        };
      }),
    ).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not compare a race result", {
          workerId: row.workerId,
          error,
        }).pipe(Effect.as(null)),
      ),
    );
    yield* store.raceResult(row.workerId, result);
    yield* announce;
  });

  yield* forkParked(
    Effect.forever(
      Queue.take(checkQueue).pipe(
        Effect.andThen(store.uncheckedRacers),
        Effect.flatMap((rows) =>
          Effect.forEach(rows, measureRace, {
            concurrency: 2,
            discard: true,
          }),
        ),
        Effect.catchCause((cause) => Effect.logWarning("Race checks could not finish", { cause })),
      ),
    ),
  );

  const raceAction: SwarmsShape["raceAction"] = Effect.fn("Swarms.raceAction")(
    function* (scope, input) {
      if (fox === undefined) return yield* invalid("Racing is unavailable on this server.");
      const { swarm, rows } = yield* requireSwarm(scope, input.swarmId);
      const race = swarm.race;
      if (race === null || swarm.leadThreadId !== input.leadThreadId) {
        return yield* invalid("This race does not belong to this chat.");
      }
      const lead = yield* shellOf(input.leadThreadId);
      if (lead === null || lead.activeRunId !== null) {
        return yield* invalid("Wait until this chat is idle.");
      }
      const cwd = yield* fox
        .resolve({ projectId: lead.projectId, threadId: lead.id })
        .pipe(Effect.mapError(() => invalid("This chat's checkout is unavailable.")));
      const checkLead = Effect.gen(function* () {
        const current = yield* shellOf(lead.id);
        if (
          current === null ||
          current.deletedAt !== null ||
          current.archivedAt !== null ||
          current.activeRunId !== null ||
          current.latestRunId !== lead.latestRunId ||
          !Equal.equals(current.latestRunRequestedAt, lead.latestRunRequestedAt) ||
          current.projectId !== lead.projectId ||
          current.worktreePath !== lead.worktreePath ||
          lastMessageAt(current) !== lastMessageAt(lead)
        ) {
          return yield* invalid(
            "This chat started a new run or moved. Review the race and try again.",
          );
        }
      });
      const checkLeadCheckout = Effect.gen(function* () {
        yield* checkLead;
        const currentCwd = yield* fox
          .resolve({ projectId: lead.projectId, threadId: lead.id })
          .pipe(Effect.mapError(() => invalid("This chat's checkout is unavailable.")));
        if ((yield* workspaceLeaseKey(currentCwd)) !== (yield* workspaceLeaseKey(cwd))) {
          return yield* invalid(
            "This chat moved to a different checkout. Review the race and try again.",
          );
        }
      });
      const { programsAnswer } = input.action;
      /** The programs that keep the checkout's files from being written, or null when none do. */
      const programsRunning = Effect.gen(function* () {
        const root = yield* raceGit.rootOf(cwd);
        return yield* folderPrograms.prepare([root], { answer: programsAnswer }).pipe(
          Effect.as(null),
          Effect.catch((error) =>
            error.chats === undefined
              ? Effect.succeed({ programs: error.programs })
              : Effect.fail(invalid(error.message)),
          ),
        );
      });
      if (input.action.type === "undo") {
        const kept = race.kept;
        const homeId = kept?.homeId;
        if (race.undone || kept === null || homeId === undefined)
          return yield* invalid("There is no result to take back.");
        return yield* withWorkspaceLease(
          cwd,
          threadDispatch.withDeletionLock(
            threadDispatch.withLock(
              lead.id,
              Effect.gen(function* () {
                yield* checkLeadCheckout;
                const running = yield* programsRunning;
                if (running !== null) return running;
                yield* home.takeBack(homeId).pipe(Effect.mapError(raceFailure));
                yield* stored(
                  store.updateRace(swarm.swarmId, {
                    ...race,
                    undone: true,
                    kept: { ...kept, cleanup: [] },
                  }),
                );
                yield* announce;
                return "done" as const;
              }),
            ),
          ),
        );
      }
      const { workerId, discard } = input.action;
      const prior =
        race.undone ||
        (race.kept?.homeId !== undefined &&
          !(yield* home.isAdded(race.kept.homeId).pipe(Effect.mapError(raceFailure))))
          ? null
          : race.kept;
      if (prior !== null && prior.workerId !== workerId) {
        return yield* invalid("This race already has a result.");
      }
      if (prior !== null && prior.cleanup.length === 0) return "done" as const;
      const winner = rows.find((row) => row.workerId === workerId);
      const selected = winner?.threadId == null ? null : yield* shellOf(winner.threadId);
      const selectedTree = prior === null ? winner?.raceResult?.tree : undefined;
      if (prior === null) {
        if (
          selectedTree === undefined ||
          winner?.raceResult?.evidence.files === 0 ||
          winner?.state !== "done"
        ) {
          return yield* invalid("There are no changes to keep from this result.");
        }
        if (selected?.worktreePath == null || selected.activeRunId !== null) {
          return yield* invalid("The selected folder changed. Review the worker chat.");
        }
        const fits = yield* home.status(selected.id).pipe(Effect.mapError(raceFailure));
        if (fits.state === "clash" || fits.state === "fitting") {
          return yield* invalid(
            `This result does not fit the folder as it is now: ${fits.clashes
              .slice(0, 5)
              .map((clash) => clash.path)
              .join(", ")}. Open its chat and choose "Let the agent fit it".`,
          );
        }
      }
      const checkSelected = Effect.gen(function* () {
        if (selectedTree === undefined || selected?.worktreePath == null) return;
        const current = yield* shellOf(selected.id);
        if (
          current?.worktreePath !== selected.worktreePath ||
          current.activeRunId !== null ||
          (yield* raceGit.treeOf(selected.worktreePath)) !== selectedTree
        ) {
          return yield* invalid("The selected folder changed. Review the worker chat.");
        }
      });
      const losingCheckouts = Effect.fnUntraced(function* (
        workers: ReadonlyArray<SwarmStore.WorkerRow>,
      ) {
        const losing: Array<{
          workerId: string;
          threadId: ThreadId;
          path: string;
          active: boolean;
        }> = [];
        for (const row of workers) {
          if (
            row.threadId === null ||
            row.workerId === workerId ||
            (prior !== null && !prior.cleanup.includes(row.workerId))
          )
            continue;
          const child = yield* shellOf(row.threadId);
          if (
            child?.worktreePath == null ||
            !(yield* fs
              .exists(child.worktreePath)
              .pipe(Effect.mapError(() => invalid("Could not read the losing checkout."))))
          )
            continue;
          losing.push({
            workerId: row.workerId,
            threadId: child.id,
            path: child.worktreePath,
            active: child.activeRunId !== null,
          });
        }
        return losing;
      });
      const checkOwnership = Effect.fnUntraced(function* (
        losing: Effect.Success<ReturnType<typeof losingCheckouts>>,
      ) {
        if (losing.length === 0) return;
        const bindings = yield* projections
          .getThreadWorktreePaths({ includeArchived: true })
          .pipe(Effect.mapError(() => invalid("Could not check who uses the losing checkouts.")));
        const projectShells = yield* projects
          .listShells()
          .pipe(
            Effect.mapError(() =>
              invalid("Could not check which projects use the losing checkouts."),
            ),
          );
        const projectRoots = yield* Effect.forEach(
          [cwd, ...projectShells.map(({ workspaceRoot }) => workspaceRoot)],
          workspaceLeaseKey,
          { concurrency: 8 },
        );
        for (const entry of losing) {
          const bound = yield* TaskFolders.findWorktreeThreadIds(bindings, entry.path).pipe(
            Effect.provideService(FileSystem.FileSystem, fs),
          );
          const checkout = yield* workspaceLeaseKey(entry.path);
          if (
            bound.some((threadId) => threadId !== entry.threadId) ||
            projectRoots.some((root) => isSameOrInsideProjectPath(checkout, root))
          ) {
            return yield* invalid("Another chat or project uses a losing checkout.");
          }
        }
      });
      const approved = discard ? (input.action.discardWorkerIds ?? []) : [];
      /** A folder with such files stays whole, so nothing in it needs a yes. */
      const ownFiles = (folder: string) =>
        LocalFiles.find(folder).pipe(
          Effect.map(({ files }) => files.slice(0, 5)),
          Effect.provideService(GitVcsDriver.GitVcsDriver, git),
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
          Effect.mapError(() => invalid("Could not check the files of a losing checkout.")),
        );
      const requiresDiscard = (losing: Effect.Success<ReturnType<typeof losingCheckouts>>) =>
        Effect.filter(losing, (entry) =>
          entry.active
            ? Effect.succeed(true)
            : ownFiles(entry.path).pipe(
                Effect.flatMap((own) =>
                  own.length > 0
                    ? Effect.succeed(false)
                    : raceGit.hasDiscardableWork(entry.path, race.base),
                ),
              ),
        ).pipe(Effect.map((entries) => entries.map(({ workerId }) => workerId)));
      yield* checkLead;
      yield* checkSelected;
      const initialLosers = yield* losingCheckouts(rows);
      yield* checkOwnership(initialLosers);
      const initiallyRequired = yield* requiresDiscard(initialLosers);
      if (initiallyRequired.some((id) => !approved.includes(id))) {
        return { discardWorkerIds: initiallyRequired };
      }
      // Cancellation dispatches to the lead and workers. Take their command locks after it returns.
      if (prior === null) yield* stop(scope, { swarmId: swarm.swarmId });
      const losing = yield* losingCheckouts(yield* stored(store.workersOf(swarm.swarmId)));
      const finishKeep = Effect.gen(function* () {
        yield* checkLeadCheckout;
        yield* checkSelected;
        yield* checkOwnership(losing);
        const currentLosers = yield* losingCheckouts(yield* stored(store.workersOf(swarm.swarmId)));
        if (
          currentLosers.length !== losing.length ||
          currentLosers.some((entry, index) => {
            const locked = losing[index];
            return entry.threadId !== locked?.threadId || entry.path !== locked.path;
          })
        ) {
          return yield* invalid("A losing checkout changed. Review it before keeping a result.");
        }
        if (currentLosers.some((entry) => entry.active)) {
          return yield* invalid(
            "A losing checkout is still in use. Try again when its chat is idle.",
          );
        }
        const discardWorkerIds = yield* requiresDiscard(currentLosers);
        if (discardWorkerIds.some((id) => !approved.includes(id))) return { discardWorkerIds };
        let kept = prior;
        if (selectedTree !== undefined) {
          const running = yield* programsRunning;
          if (running !== null) return running;
          if (selected?.worktreePath == null)
            return yield* invalid("The selected folder changed. Review the worker chat.");
          const added = yield* home
            .bring({
              threadId: selected.id,
              folder: cwd,
              copy: selected.worktreePath,
              base: yield* raceGit.treeOfCommit(selected.worktreePath, race.base),
              result: selectedTree,
              kind: "changes",
              message: swarm.title,
            })
            .pipe(Effect.mapError(raceFailure));
          kept = {
            workerId,
            tree: selectedTree,
            lastMessageAt: lastMessageAt(lead),
            discard: false,
            homeId: added.id,
            cleanup: losing.map((entry) => entry.workerId),
          };
          yield* stored(store.updateRace(swarm.swarmId, { ...race, kept, undone: false }));
          yield* announce;
        }
        if (kept === null) return yield* invalid("There are no changes to keep from this result.");
        const failed = [];
        const keptFolders = [...(prior?.keptFolders ?? [])];
        for (const entry of losing) {
          const files = yield* ownFiles(entry.path);
          if (files.length > 0) {
            keptFolders.push({ workerId: entry.workerId, files });
            continue;
          }
          const removal = yield* git
            .removeWorktree({
              cwd,
              path: entry.path,
              force: discardWorkerIds.includes(entry.workerId),
            })
            .pipe(Effect.result);
          if (removal._tag === "Failure") {
            failed.push(entry.workerId);
            yield* Effect.logWarning("Could not remove race checkout", {
              workerId: entry.workerId,
              error: removal.failure,
            });
          }
        }
        yield* stored(
          store.updateRace(swarm.swarmId, {
            ...race,
            undone: false,
            kept: {
              ...kept,
              cleanup: failed,
              ...(keptFolders.length === 0 ? {} : { keptFolders }),
            },
          }),
        );
        yield* announce;
        if (failed.length !== 0) {
          return yield* invalid(
            "The result was kept. Some worktrees could not be removed. Try cleanup again.",
          );
        }
        return "done" as const;
      });
      const workers = [
        ...new Set([
          ...losing.map(({ threadId }) => threadId),
          ...(selected === null ? [] : [selected.id]),
        ]),
      ]
        .filter((id) => id !== lead.id)
        .sort();
      return yield* withWorkspaceLeases(
        [
          cwd,
          ...losing.map(({ path }) => path),
          ...(prior === null && selected?.worktreePath ? [selected.worktreePath] : []),
        ],
        threadDispatch.withDeletionLock(
          threadDispatch.withLock(
            lead.id,
            workers.reduceRight(
              (effect, threadId) => threadDispatch.withLock(threadId, effect),
              finishKeep,
            ),
          ),
        ),
      );
    },
    (effect) => raceLock.withPermits(1)(Effect.uninterruptible(effect)),
  );

  return {
    start,
    missingInCopies,
    raceStart,
    raceAction,
    raceStatuses: () => stored(store.raceStatuses),
    acceptPeer,
    resumePeer,
    cancelPeer,
    requirePaired,
    selectPeerWorker: (projectId, target, lead) =>
      orchestrator.selectSwarmWorker(projectId, target, { lead }),
    peerCapacity,
    exportBranch,
    send,
    sendAll,
    wait,
    read,
    list,
    setRunOn,
    stop,
    subscribeChanges: Effect.fn("Swarms.subscribeChanges")(function* (includeActivity = true) {
      const state = yield* PubSub.subscribe(changed);
      if (!includeActivity) return Stream.fromSubscription(state);
      const activity = yield* PubSub.subscribe(outputChanged);
      return Stream.merge(Stream.fromSubscription(state), Stream.fromSubscription(activity));
    }),
  } satisfies SwarmsShape;
});

export const layer = Layer.effect(Swarms, make).pipe(
  Layer.provide(PairKeys.layer),
  Layer.provide(SwarmStore.layer),
  Layer.provide(processRunnerLayer),
  Layer.provide(ThreadCommandExecutor.layer),
  Layer.provide(OrchestratorMcpService.layer),
  Layer.provide(HandoffGit.layer),
);
