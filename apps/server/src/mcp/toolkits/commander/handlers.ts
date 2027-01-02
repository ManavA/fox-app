import type { PlanError } from "@t3tools/contracts/commander";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import { BotChats } from "../../../bots/BotChats.ts";
import * as Commander from "../../../commander/Commander.ts";
import { narrowedBody, narrower, type PlanRequest } from "../../../commander/planRequest.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import { isFromPerson } from "../../isFromPerson.ts";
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

const HELP = [
  "start runs the work now. Give `plan` a title and steps, each with a name and a task that says everything its agent needs.",
  "order is sequential (each step gets the result of the one before) or parallel.",
  'trigger repeats it: {"kind":"daily","time":"09:00"} every day, {"kind":"interval","minutes":30}, {"kind":"at","at":"2027-01-31T09:00:00+01:00"} once, or {"kind":"change","project":"shop","branch":"main","commits":"local"} when a branch changes ("pushed" follows origin).',
  "checks are commands that Fox runs itself on a step's commit, such as the project's tests. Leave them out if you do not know any.",
  "A step never gets a wider permission mode than this chat. Each step works in its own copy of the project and commits there.",
].join("\n");

export const layer = McpToolAccess.toLayer(CommanderToolkit, {
  t3_commander_plan: McpToolAccess.actsAsCaller((input, activeRunId) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "Commander plans");
      const commander = yield* Commander.Commander;
      const chats = yield* BotChats;
      const bot = yield* chats.of({ id: thread.threadId });
      const botHome = bot?.kind === "commander" && bot.own && bot.taskId === null;
      if (thread.subagent === true || (!botHome && !(yield* commander.isChat(thread.threadId)))) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Only the Commander's home chat can use this tool.",
        });
      }
      const ownPlan = Effect.fnUntraced(function* (planId: string) {
        const plan = yield* commander.get(planId).pipe(Effect.mapError(refused));
        return plan.threadId === thread.threadId
          ? plan
          : yield* invalid("This plan belongs to a different chat.");
      });
      const chatMode = scope.commanderWindowRuntimeMode ?? "approval-required";
      const mode = narrower(chatMode, scope.runtimeModeCeiling ?? "full-access");
      const write = Effect.fnUntraced(function* (request: PlanRequest, planId?: string) {
        const threads = yield* ThreadManagement.ThreadManagementService;
        const shell = yield* threads
          .getThreadShell(thread.threadId)
          .pipe(Effect.mapError((error) => invalid(error.message)));
        const body = yield* commander
          .complete(request, { agent: shell?.modelSelection, mode })
          .pipe(Effect.mapError(refused));
        return yield* commander
          .draft({ threadId: thread.threadId, body, planId })
          .pipe(Effect.mapError(refused));
      });
      switch (input.action) {
        case "help":
          return { help: HELP };
        case "facts":
          return {
            facts: yield* commander.facts(input.cursor ?? 0).pipe(Effect.mapError(refused)),
          };
        case "branches": {
          const project = yield* required(input.project, "project");
          return { branches: yield* commander.branches(project).pipe(Effect.mapError(refused)) };
        }
        case "list":
          return { plans: yield* commander.list };
        case "show": {
          const planId = yield* required(input.planId, "planId");
          return { plan: yield* commander.get(planId).pipe(Effect.mapError(refused)) };
        }
        case "stop": {
          const { planId } = yield* ownPlan(yield* required(input.planId, "planId"));
          return {
            plan: yield* commander.turnOff(planId).pipe(Effect.mapError(refused)),
            next: "Stopped.",
          };
        }
        case "start": {
          if (input.planId === undefined && input.plan === undefined) {
            return yield* invalid("start needs `plan` for new work, or `planId` of a saved plan.");
          }
          const saved = input.planId === undefined ? undefined : yield* ownPlan(input.planId);
          const plan = input.plan === undefined ? saved! : yield* write(input.plan, input.planId);
          // A saved plan can be from a time when this chat had more rights.
          const body = narrowedBody(plan.body, mode);
          if (body !== undefined) {
            yield* commander
              .draft({ threadId: thread.threadId, body, planId: plan.planId })
              .pipe(Effect.mapError(refused));
          }
          const asksFirst =
            mode !== "full-access" || !(yield* isFromPerson(thread.threadId, activeRunId));
          const started = yield* commander
            .startFromChat(plan.planId, {
              threadId: thread.threadId,
              asksFirst,
              label: "Commander",
            })
            .pipe(Effect.mapError(refused));
          return {
            plan: started ?? plan,
            next: asksFirst
              ? "Not started yet. Fox asks the person on the card in this chat. Tell them so in one short sentence and end your turn."
              : "Started. The card in this chat shows each step. Say so in one short sentence and end your turn.",
          };
        }
        case "draft":
        case "change": {
          const request = yield* required(input.plan, "plan");
          const planId =
            input.action === "change" ? yield* required(input.planId, "planId") : undefined;
          if (planId !== undefined) yield* ownPlan(planId);
          return {
            plan: yield* write(request, planId),
            next: "Saved, not started. Start it with its planId when the person says so.",
          };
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
    McpToolAccess.writesOwnerWork("draft, change, start or stop plans", (input, activeRunId) =>
      Effect.gen(function* () {
        const commander = yield* Commander.Commander;
        if (input.action === "turn-off") {
          const planId = yield* required(input.planId, "planId");
          return { plan: yield* commander.turnOff(planId).pipe(Effect.mapError(refused)) };
        }
        const planId =
          input.action === "change" ? yield* required(input.planId, "planId") : input.planId;
        const { thread, client } = yield* McpInvocationContext.McpInvocationContext;
        const plan =
          input.action === "start" && input.plan === undefined
            ? yield* commander.get(yield* required(planId, "planId")).pipe(Effect.mapError(refused))
            : yield* commander
                .draft({
                  planId: input.action === "draft" ? undefined : planId,
                  threadId: input.threadId ?? thread?.threadId ?? null,
                  body: yield* required(input.plan, "plan"),
                })
                .pipe(Effect.mapError(refused));
        if (input.action !== "start") return { plan };
        // An agent in a chat can also start plans from its shell, under the rules of that chat.
        const chatId =
          thread === undefined && client?.startedByUser !== true ? input.threadId : undefined;
        let asksFirst =
          thread !== undefined && !(yield* isFromPerson(thread.threadId, activeRunId));
        if (chatId !== undefined) {
          const threads = yield* ThreadManagement.ThreadManagementService;
          const chat = yield* threads
            .getThreadShell(chatId)
            .pipe(Effect.mapError((error) => invalid(error.message)));
          const mode = chat?.runtimeMode ?? "approval-required";
          const body = narrowedBody(plan.body, mode);
          if (body !== undefined) {
            yield* commander
              .draft({ threadId: plan.threadId, body, planId: plan.planId })
              .pipe(Effect.mapError(refused));
          }
          asksFirst =
            mode !== "full-access" || !(yield* isFromPerson(chatId, chat?.activeRunId ?? null));
        }
        const started = yield* commander
          .startFromChat(plan.planId, {
            threadId: thread?.threadId ?? chatId ?? plan.threadId,
            asksFirst,
            label: thread === undefined ? "Terminal" : "Agent",
          })
          .pipe(Effect.mapError(refused));
        return { plan: started ?? plan };
      }),
    ),
  ),
});
