import type { PlanError } from "@t3tools/contracts/commander";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import { BotChats } from "../../../bots/BotChats.ts";
import * as Commander from "../../../commander/Commander.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { CommanderToolkit } from "./tools.ts";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const required = <A>(value: A | undefined, name: string) =>
  value === undefined
    ? Effect.fail(invalid(`This action needs \`${name}\`.`))
    : Effect.succeed(value);
const refused = (error: PlanError) => invalid(error.detail);

export const layer = McpToolAccess.toLayer(CommanderToolkit, {
  t3_commander_plan: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "Commander plans");
      const chats = yield* BotChats;
      const bot = yield* chats.of({ id: thread.threadId });
      if (
        thread.subagent === true ||
        bot?.kind !== "commander" ||
        !bot.own ||
        bot.taskId !== null
      ) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Only the Commander's home chat can use this tool.",
        });
      }
      const commander = yield* Commander.Commander;
      switch (input.action) {
        case "help":
          return {
            help: "Use t3_project_list for project IDs. Pick the source branch and whether to follow commits locally or on origin. Name an agent and model, give each target its checks and any setup they need, and keep the initial limits small. Save a draft and ask the person to use Try once on its card.",
          };
        case "list":
          return { plans: yield* commander.list };
        case "show": {
          const planId = yield* required(input.planId, "planId");
          return { plan: yield* commander.get(planId).pipe(Effect.mapError(refused)) };
        }
        case "draft": {
          const body = yield* required(input.plan, "plan");
          const plan = yield* commander
            .draft({ threadId: thread.threadId, body })
            .pipe(Effect.mapError(refused));
          return { plan };
        }
      }
    }),
  ),
  t3_plan: McpToolAccess.either(
    (input) => input.action === "list" || input.action === "read",
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const commander = yield* Commander.Commander;
        if (input.action === "list") return { plans: yield* commander.list };
        const planId = yield* required(input.planId, "planId");
        return { plan: yield* commander.get(planId).pipe(Effect.mapError(refused)) };
      }),
    ),
    McpToolAccess.writesOwnerWork("draft, change or stop plans", (input) =>
      Effect.gen(function* () {
        const commander = yield* Commander.Commander;
        if (input.action === "turn-off") {
          const planId = yield* required(input.planId, "planId");
          return { plan: yield* commander.turnOff(planId).pipe(Effect.mapError(refused)) };
        }
        const planId =
          input.action === "change" ? yield* required(input.planId, "planId") : undefined;
        const body = yield* required(input.plan, "plan");
        const plan = yield* commander
          .draft({ planId, threadId: input.threadId ?? null, body })
          .pipe(Effect.mapError(refused));
        return { plan };
      }),
    ),
  ),
});
