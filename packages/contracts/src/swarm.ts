import * as Schema from "effect/Schema";
import { CollisionClashes } from "./collisionGuard.ts";

import { EnvironmentId, NodeId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ExecutionEnvironmentPlatformOs } from "./environment.ts";
import { OrchestrationV2PendingRuntimeRequestSummary } from "./orchestrationV2.ts";

export const SwarmMachine = Schema.Struct({
  label: Schema.String,
  os: ExecutionEnvironmentPlatformOs,
});
export const SwarmCapacity = Schema.Struct({ free: Schema.Int, machine: SwarmMachine });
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
  pendingRequest: Schema.NullOr(OrchestrationV2PendingRuntimeRequestSummary),
  /** Null until it starts. */
  threadId: Schema.NullOr(ThreadId),
  taskId: Schema.NullOr(NodeId),
  provider: Schema.NullOr(Schema.String),
  model: Schema.NullOr(Schema.String),
  branch: Schema.NullOr(Schema.String),
  lastLine: Schema.NullOr(Schema.String),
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
  workers: Schema.Array(SwarmWorker),
  clashes: Schema.optionalKey(CollisionClashes),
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

export const SwarmListResult = Schema.Struct({
  swarms: Schema.Array(Swarm),
  clashes: Schema.optionalKey(CollisionClashes),
  running: Schema.Int,
  limit: Schema.Int,
});
export const SwarmSendResult = Schema.Struct({
  workers: Schema.Array(SwarmWorker),
  failures: Schema.Array(SwarmSendFailure),
});
