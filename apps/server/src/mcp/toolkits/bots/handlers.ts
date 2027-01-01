import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as Bots from "../../../bots/Bots.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { BotToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(BotToolkit, {
  t3_bot_note: McpToolAccess.actsAsCaller(({ text }) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "t3_bot_note");
      const bots = yield* Bots.Bots;
      yield* bots
        .note(thread.threadId, text)
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({ code: "invalid_request", message: error.detail }),
          ),
        );
      return { kept: true as const };
    }),
  ),
});
