import type { PlanError } from "@t3tools/contracts/commander";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as Commander from "../../../commander/Commander.ts";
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
