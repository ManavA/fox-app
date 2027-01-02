import { AgentProgram, AgentProgramsAnswer } from "./agentPrograms.ts";
import { ChatAttachment } from "./chatAttachment.ts";
import { OrchestrationMessageContext } from "./composerContext.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import * as Schema from "effect/Schema";
import { CollisionClashes } from "./collisionGuard.ts";

import {
  EnvironmentId,
  MessageId,
  NodeId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ExecutionEnvironmentPlatformOs } from "./environment.ts";
import { SwarmRunOn } from "./settings.ts";
import {
  OrchestrationV2ActivityLine,
  OrchestrationV2PendingRuntimeRequestSummaryJson,
  OrchestrationV2ThreadLaunchInput,
} from "./orchestrationV2.ts";

/** Raised when a computer could no longer give a worker to one that runs an older Fox. */
export const SWARM_WORKERS_VERSION = 1;

export const SwarmMachine = Schema.Struct({
  label: Schema.String,
  os: ExecutionEnvironmentPlatformOs,
});
/** How busy a computer is. Older ones give only `free`. */
const SwarmRoom = {
  used: Schema.optionalKey(Schema.Int),
  limit: Schema.optionalKey(Schema.Int),
  memoryFree: Schema.optionalKey(Schema.Number),
};
export const SwarmCapacity = Schema.Struct({
  free: Schema.Int,
  machine: SwarmMachine,
  ...SwarmRoom,
});
export type SwarmCapacity = typeof SwarmCapacity.Type;
export const SwarmGitCommit = Schema.String.check(
  Schema.isPattern(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u),
);
const SwarmCommit = {
  commit: SwarmGitCommit,
  relativeUrl: Schema.NullOr(Schema.String),
  uncommitted: Schema.optional(Schema.Literal(true)),
};
export const SwarmCommitBundle = Schema.Struct({
  ...SwarmCommit,
  repositoryKey: Schema.optional(TrimmedNonEmptyString),
  repositories: Schema.optional(
    Schema.Array(
      Schema.Struct({
        ...SwarmCommit,
        repositoryKey: TrimmedNonEmptyString,
      }),
    ),
  ),
});
export type SwarmCommitBundle = typeof SwarmCommitBundle.Type;

export const SwarmWorkerState = Schema.Literals([
  "queued",
  "working",
  /** Waits for an answer or an approval. */
  "blocked",
  "done",
  "failed",
  "stopped",
]);
export type SwarmWorkerState = typeof SwarmWorkerState.Type;

/** Why queued workers have not started. */
export const SwarmWaitReason = Schema.Literals(["limit", "memory", "machine"]);
export type SwarmWaitReason = typeof SwarmWaitReason.Type;
/** An overloaded processor or disk, or another worker that still works in the shared folder. */
export const SwarmWaitDetail = Schema.Literals(["load", "folder"]);
export type SwarmWaitDetail = typeof SwarmWaitDetail.Type;

/** What Fox found on one computer when it looked for a place for a worker. */
export const SwarmPlace = Schema.Struct({
  environmentId: EnvironmentId,
  label: Schema.String,
  state: Schema.Literals([
    "chosen",
    /** Another one had more room. */
    "passed",
    "full",
    "memory",
    "system",
    "unreachable",
    "no_project",
    "closed",
    "update",
    /** Only `detail` says why. */
    "other",
  ]),
  /** The system it needs, the computer to update, or what an agent program said. */
  detail: Schema.optionalKey(Schema.String),
  ...SwarmRoom,
});
export type SwarmPlace = typeof SwarmPlace.Type;

export const RaceEffort = Schema.Struct({
  id: TrimmedNonEmptyString,
  value: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
});
export const SwarmWorker = Schema.Struct({
  workerId: TrimmedNonEmptyString,
  title: Schema.String,
  state: SwarmWorkerState,
  /** Why it failed or was stopped. */
  reason: Schema.NullOr(Schema.String),
  /** 1 for a worker of the lead, 2 for a worker of that worker. */
  depth: Schema.Int,
  parentThreadId: ThreadId,
  /** The machine it runs on. `threadId` is only unique together with it. */
  environmentId: EnvironmentId,
  machine: Schema.NullOr(SwarmMachine),
  disconnected: Schema.optional(Schema.Literal(true)),
  places: Schema.optionalKey(Schema.Array(SwarmPlace)),
  pendingRequest: Schema.NullOr(OrchestrationV2PendingRuntimeRequestSummaryJson),
  /** Null until it starts. */
  threadId: Schema.NullOr(ThreadId),
  taskId: Schema.NullOr(NodeId),
  provider: Schema.NullOr(Schema.String),
  model: Schema.NullOr(Schema.String),
  /** The model it should have had, when its computer took another one. */
  wantedModel: Schema.optionalKey(Schema.String),
  effort: Schema.optionalKey(RaceEffort),
  /** The repository's commit hooks that Fox did not run for its commits. */
  hooksNotRun: Schema.optionalKey(Schema.Array(Schema.String)),
  /** The person signs commits, and Fox did not sign these. */
  notSigned: Schema.optionalKey(Schema.Literal(true)),
  branch: Schema.NullOr(Schema.String),
  lastLine: Schema.NullOr(Schema.String),
  lastActivity: Schema.optional(OrchestrationV2ActivityLine),
  changedFiles: Schema.NullOr(
    Schema.Struct({ count: Schema.Int, paths: Schema.Array(Schema.String) }),
  ),
  createdAt: Schema.String,
  startedAt: Schema.NullOr(Schema.String),
  endedAt: Schema.NullOr(Schema.String),
});
export type SwarmWorker = typeof SwarmWorker.Type;

export const SwarmSendFailure = Schema.Struct({
  workerId: TrimmedNonEmptyString,
  reason: Schema.String,
});
export type SwarmSendFailure = typeof SwarmSendFailure.Type;
export const SwarmCounts = Schema.Struct({
  queued: Schema.Int,
  working: Schema.Int,
  blocked: Schema.Int,
  done: Schema.Int,
  failed: Schema.Int,
  stopped: Schema.Int,
});
export type SwarmCounts = typeof SwarmCounts.Type;

export const RaceEvidence = Schema.Struct({
  checks: Schema.Literals(["passed", "failed", "none", "unavailable"]),
  failedChecks: Schema.Array(Schema.String),
  checkCommands: Schema.optionalKey(Schema.Array(Schema.String)),
  checkReason: Schema.optionalKey(
    Schema.Literals([
      "no-test-command",
      "cannot-start",
      "timed-out",
      "checkout-changed",
      "needs-permission",
    ]),
  ),
  callers: Schema.NullOr(Schema.Int),
  files: Schema.Int,
  lines: Schema.Int,
});
export type RaceEvidence = typeof RaceEvidence.Type;

/** A losing folder that stays for ignored files, such as `.env`, that exist only there. */
export const RaceKeptFolder = Schema.Struct({
  workerId: Schema.String,
  /** The first few; a folder ends in a slash. */
  files: Schema.Array(Schema.String),
});
export type RaceKeptFolder = typeof RaceKeptFolder.Type;

export const RaceView = Schema.Struct({
  results: Schema.Record(Schema.String, Schema.NullOr(RaceEvidence)),
  suggestion: Schema.NullOr(
    Schema.Struct({
      workerId: Schema.String,
      reason: Schema.Literals(["checks-passed", "fewer-callers", "smallest-change"]),
    }),
  ),
  kept: Schema.NullOr(Schema.String),
  canUndo: Schema.Boolean,
  cleanupPending: Schema.Boolean,
  undone: Schema.Boolean,
  availableWorkerIds: Schema.optionalKey(Schema.Array(Schema.String)),
  keptFolders: Schema.optionalKey(Schema.Array(RaceKeptFolder)),
});
export type RaceView = typeof RaceView.Type;

export const Swarm = Schema.Struct({
  swarmId: TrimmedNonEmptyString,
  title: Schema.String,
  leadThreadId: ThreadId,
  /** The machine whose server coordinates it: the lead's. */
  environmentId: EnvironmentId,
  createdAt: Schema.String,
  stoppedAt: Schema.NullOr(Schema.String),
  counts: SwarmCounts,
  /** Null while nothing is queued. */
  waitingFor: Schema.NullOr(SwarmWaitReason),
  /** Separate, because older apps refuse a `waitingFor` they do not know. */
  waitingDetail: Schema.optionalKey(SwarmWaitDetail),
  workers: Schema.Array(SwarmWorker),
  clashes: Schema.optionalKey(CollisionClashes),
  runOn: Schema.optionalKey(SwarmRunOn),
  race: Schema.optionalKey(RaceView),
});
export type Swarm = typeof Swarm.Type;

export const SwarmTask = Schema.Struct({
  task: TrimmedNonEmptyString.check(Schema.isMaxLength(120_000)),
  title: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(200))),
  provider: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description:
        "Agent program, such as claudeAgent, codex or opencode. Default: swarm worker setting.",
    }),
  ),
  model: Schema.optional(TrimmedNonEmptyString),
  machine: Schema.optional(
    TrimmedNonEmptyString.annotate({ description: 'Paired machine name or id, or "any".' }),
  ),
  system: Schema.optional(ExecutionEnvironmentPlatformOs),
  shared: Schema.optional(
    Schema.Boolean.annotate({
      description: "Work in your folder. Only for tasks that change no files.",
    }),
  ),
});
export type SwarmTask = typeof SwarmTask.Type;

export const RaceStatus = Schema.Literals(["working", "choose"]);
export type RaceStatus = typeof RaceStatus.Type;
export const RaceLeadStatus = Schema.Struct({ threadId: ThreadId, status: RaceStatus });
export type RaceLeadStatus = typeof RaceLeadStatus.Type;
export const SwarmListResult = Schema.Struct({
  raceStatuses: Schema.optionalKey(Schema.Array(RaceLeadStatus)),
  clashScanPendingThreadIds: Schema.optionalKey(Schema.Array(ThreadId)),
  swarms: Schema.Array(Swarm),
  clashes: Schema.optionalKey(CollisionClashes),
  running: Schema.Int,
  limit: Schema.Int,
  /** The other computers that take workers from this one. */
  computers: Schema.optionalKey(
    Schema.Array(Schema.Struct({ environmentId: EnvironmentId, label: Schema.String })),
  ),
});
export const SwarmSendResult = Schema.Struct({
  workers: Schema.Array(SwarmWorker),
  failures: Schema.Array(SwarmSendFailure),
});

export const RaceStart = Schema.Struct({
  leadThreadId: ThreadId,
  task: SwarmTask.fields.task,
  attachments: Schema.optional(Schema.Array(ChatAttachment)),
  context: Schema.optional(OrchestrationMessageContext),
  messageId: Schema.optional(MessageId),
  createThread: Schema.optional(
    OrchestrationV2ThreadLaunchInput.mapFields(
      ({
        projectId,
        title,
        modelSelection,
        runtimeMode,
        interactionMode,
        workspaceStrategy,
        group,
      }) => ({
        projectId,
        title,
        modelSelection,
        runtimeMode,
        interactionMode,
        workspaceStrategy,
        group,
      }),
    ),
  ),
  agents: Schema.Array(
    Schema.Struct({
      instanceId: ProviderInstanceId,
      model: TrimmedNonEmptyString,
      effort: Schema.optionalKey(RaceEffort),
    }),
  ).check(Schema.isMinLength(2), Schema.isMaxLength(4)),
});
export type RaceStart = typeof RaceStart.Type;

export const RaceAction = Schema.Struct({
  leadThreadId: ThreadId,
  swarmId: TrimmedNonEmptyString,
  action: Schema.Union([
    Schema.Struct({
      type: Schema.Literal("keep"),
      workerId: TrimmedNonEmptyString,
      discard: Schema.Boolean,
      discardWorkerIds: Schema.optionalKey(Schema.Array(Schema.String)),
      programsAnswer: Schema.optionalKey(AgentProgramsAnswer),
    }),
    Schema.Struct({
      type: Schema.Literal("undo"),
      programsAnswer: Schema.optionalKey(AgentProgramsAnswer),
    }),
  ]),
});
export type RaceAction = typeof RaceAction.Type;

export const RaceActionResult = Schema.Union([
  Schema.Literals(["done", "confirm-discard"]),
  Schema.Struct({ discardWorkerIds: Schema.Array(Schema.String) }),
  /** Nothing was changed: these programs of agents still run. Empty when Fox cannot look. */
  Schema.Struct({ programs: Schema.Array(AgentProgram) }),
]);
export type RaceActionResult = typeof RaceActionResult.Type;
