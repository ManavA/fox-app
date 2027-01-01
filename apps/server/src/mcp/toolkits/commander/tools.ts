import { ThreadId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { Plan, PlanBody } from "@t3tools/contracts/commander";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as Schema from "effect/Schema";

import * as BotChats from "../../../bots/BotChats.ts";
import * as Commander from "../../../commander/Commander.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const PlanTool = Tool.make("t3_plan", {
  description:
    "Plans: work that starts by itself when a branch gets new commits, in several projects, each in its own copy, with checks that Fox runs itself. list and read show plans with the results of their runs. draft writes a new plan from `plan` and shows it as a card in the chat `threadId`. change writes the next version of `planId`. turn-off stops a plan. Only the person can try a plan or turn it on, on its card.",
  parameters: Schema.Struct({
    action: Schema.Literals(["list", "read", "draft", "change", "turn-off"]),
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
    "Read plan help, list plans, show a plan and its results, or save a new inactive draft to this Commander chat. The person can try or turn on the draft from its card.",
  parameters: Schema.Struct({
    action: Schema.Literals(["help", "list", "show", "draft"]),
    planId: Schema.optional(TrimmedNonEmptyString),
    plan: Schema.optional(PlanBody),
  }),
  success: Schema.Struct({
    help: Schema.optional(Schema.String),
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
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.commanderOnly);

export const CommanderToolkit = Toolkit.make(PlanTool, CommanderPlanTool);
