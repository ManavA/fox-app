import {
  EnvironmentId,
  ProjectId,
  NodeId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure, OrchestratorMcpTarget } from "@t3tools/contracts/orchestratorMcp";
import { MAX_SWARM_WORKERS } from "@t3tools/contracts/settings";
import {
  Swarm,
  SwarmCapacity,
  SwarmCommitBundle,
  SwarmGitCommit,
  SwarmCounts,
  SwarmSendFailure,
  SwarmTask,
  SwarmWaitDetail,
  SwarmWaitReason,
  SwarmWorkerState,
} from "@t3tools/contracts/swarm";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Swarms from "../../../swarm/Swarms.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as AssetSigner from "../../../assets/AssetSigner.ts";
import * as ServerConfig from "../../../config.ts";
import * as HandoffGit from "../../../peer/handoff/HandoffGit.ts";
import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";

export const SWARM_READ_ACTIONS = ["list", "capacity", "export-branch"] as const;

/** A worker as an agent reads it: what is unknown or usual is left out. */
export const SwarmWorkerRow = Schema.Struct({
  worker: Schema.String,
  title: Schema.String,
  state: SwarmWorkerState,
  threadId: Schema.optional(ThreadId),
  taskId: Schema.optional(NodeId),
  environmentId: Schema.optional(EnvironmentId),
  disconnected: Schema.optional(Schema.Literal(true)),
  branch: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  wantedModel: Schema.optional(Schema.String),
  hooksNotRun: Schema.optional(Schema.Array(Schema.String)),
  notSigned: Schema.optional(Schema.Literal(true)),
  lastLine: Schema.optional(Schema.String),
  result: Schema.optional(Schema.String),
  resultCut: Schema.optional(Schema.Literal(true)),
});

const SwarmTool = Tool.make("t3_swarm", {
  description:
    "Run a group of worker agents in parallel. start: `tasks`; each worker gets its own worktree and branch, and tasks over the limit wait for a place. Then end your turn: results and questions wake you. wait: up to 45 s, until `any` or `all` workers ended or are blocked. send: a `message` to a `worker` or the group. read: a `worker` and its whole result. list. stop: one `worker`, or the whole group. Answer a blocked worker with t3_pending_request on its `threadId`. For one task use delegate_task.",
  parameters: Schema.Struct({
    action: Schema.Literals([...SWARM_READ_ACTIONS, "start", "wait", "send", "read", "stop"]),
    tasks: Schema.optional(
      Schema.Array(SwarmTask).check(Schema.isMinLength(1), Schema.isMaxLength(MAX_SWARM_WORKERS)),
    ),
    title: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(200))),
    worker: Schema.optional(TrimmedNonEmptyString),
    message: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(120_000))),
    until: Schema.optional(Schema.Literals(["any", "all"])),
    group: Schema.optional(TrimmedNonEmptyString),
    projectId: Schema.optional(ProjectId),
    target: Schema.optional(OrchestratorMcpTarget),
    base: Schema.optional(SwarmGitCommit),
    threadId: Schema.optional(
      ThreadId.annotate({ description: "Outside a thread: the chat that leads the group." }),
    ),
  }),
  success: Schema.Struct({
    group: Schema.optional(Schema.String),
    counts: Schema.optional(SwarmCounts),
    waitingFor: Schema.optional(Schema.Union([SwarmWaitReason, SwarmWaitDetail])),
    workers: Schema.optional(Schema.Array(SwarmWorkerRow)),
    failures: Schema.optional(Schema.Array(SwarmSendFailure)),
    timedOut: Schema.optional(Schema.Literal(true)),
    clashes: Schema.optional(Schema.Array(Schema.String)),
    next: Schema.optional(Schema.String),
    /** For clients outside a thread. */
    swarms: Schema.optional(Schema.Array(Swarm)),
    running: Schema.optional(Schema.Int),
    limit: Schema.optional(Schema.Int),
    capacity: Schema.optional(SwarmCapacity),
    bundle: Schema.optional(SwarmCommitBundle),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    Swarms.Swarms,
    AssetSigner.AssetSigner,
    ServerConfig.ServerConfig,
    HandoffGit.HandoffGit,
    GitVcsDriver.GitVcsDriver,
    FileSystem.FileSystem,
    Path.Path,
  ],
})
  .annotate(Tool.Title, "Agent group")
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromDeepestWorkers);

export const SwarmToolkit = Toolkit.make(SwarmTool);
