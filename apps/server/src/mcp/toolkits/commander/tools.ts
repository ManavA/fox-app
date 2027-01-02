import { ProjectId, ThreadId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { Plan, PlanBody } from "@t3tools/contracts/commander";
import { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as Schema from "effect/Schema";

import * as BotChats from "../../../bots/BotChats.ts";
import * as Commander from "../../../commander/Commander.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import { PlanRequest } from "../../../commander/planRequest.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const PlanTool = Tool.make("t3_plan", {
  description:
    "Plans: run one or more agent steps in approved projects with checks that Fox runs itself. Plans may start manually, on an interval, or when a branch changes. list and read show plans with the results of their runs. start runs work that the person asked for at once, from `plan` or a saved `planId`; its trigger repeats it. If the work did not come from the person, Fox asks them on the card first. draft only writes a plan from `plan` and shows it as a card in the chat `threadId`: use it when the person wants to look first. change writes the next version of `planId`. turn-off stops a plan.",
  parameters: Schema.Struct({
    action: Schema.Literals(["list", "read", "start", "draft", "change", "turn-off"]),
    planId: Schema.optional(TrimmedNonEmptyString),
    threadId: Schema.optional(ThreadId),
    plan: Schema.optional(PlanBody),
  }),
  success: Schema.Struct({
    plan: Schema.optional(Plan),
    plans: Schema.optional(Schema.Array(Plan)),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    Commander.Commander,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Plans")
  .annotate(Tool.Destructive, true)
  // As with workflow runs, an agent in a thread uses the command line.
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromThreads);

const CommanderPlanTool = Tool.make("t3_commander_plan", {
  description:
    "Run one or more agents for the person. start with `plan` begins the work at once; a `trigger` repeats it. In a chat without Full access Fox asks the person once, on a card. Each step needs a name and a task. Fox fills in the rest: the only project, its current branch, this chat's agent and permission mode. Projects, agents and models go by name. Use draft only when the person says plan only or not to start yet, then start with `planId` once they agree. change writes the next version, stop ends a plan. facts lists projects with their branch, agents and models. help explains triggers and checks.",
  parameters: Schema.Struct({
    action: Schema.Literals([
      "start",
      "draft",
      "change",
      "stop",
      "list",
      "show",
      "facts",
      "branches",
      "help",
    ]),
    /** Name, folder or ID. */
    project: Schema.optional(ProjectId),
    cursor: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    planId: Schema.optional(TrimmedNonEmptyString),
    plan: Schema.optional(PlanRequest),
  }),
  success: Schema.Struct({
    /** What to tell the person about the plan now. */
    next: Schema.optional(Schema.String),
    help: Schema.optional(Schema.String),
    facts: Schema.optional(
      Schema.Struct({
        projects: Schema.Array(
          Schema.Struct({
            id: ProjectId,
            title: Schema.String,
            workspaceRoot: Schema.String,
            branch: Schema.optional(Schema.String),
          }),
        ),
        nextCursor: Schema.NullOr(Schema.Int),
        agents: Schema.Array(
          Schema.Struct({
            instanceId: Schema.String,
            models: Schema.Array(Schema.Struct({ slug: Schema.String, name: Schema.String })),
            permissions: Schema.Array(Schema.Struct({ mode: RuntimeMode, name: Schema.String })),
          }),
        ),
      }),
    ),
    branches: Schema.optional(
      Schema.Array(
        Schema.Struct({
          name: Schema.String,
          commits: Schema.Literals(["local", "pushed"]),
        }),
      ),
    ),
    plan: Schema.optional(Plan),
    plans: Schema.optional(Schema.Array(Plan)),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    BotChats.BotChats,
    McpInvocationContext.McpInvocationContext,
    Commander.Commander,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Commander plans")
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.commanderOnly);

export const CommanderToolkit = Toolkit.make(PlanTool, CommanderPlanTool);
