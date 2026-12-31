import { TaughtTaskError } from "@t3tools/contracts/taughtTasks";
import * as Effect from "effect/Effect";

import * as TaughtTasks from "../../../taughtTasks/TaughtTasks.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { TaughtTaskToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(TaughtTaskToolkit, {
  computer_task: McpToolAccess.controlsComputer(({ task: name, values = [], run, use }, caller) =>
    Effect.gen(function* () {
      const tasks = yield* TaughtTasks.TaughtTasks;
      if (run !== undefined) {
        // Refuses a run of another chat before it answers for it.
        if (use !== undefined) {
          const { status } = yield* tasks.settled(run, caller.id);
          if (status === "find") yield* tasks.answer({ run, answer: { use } });
        }
        return yield* tasks.settled(run, caller.id);
      }
      if (name === undefined)
        return yield* new TaughtTaskError({ code: "invalid", message: "Pass `task` or `run`." });
      const { projectId, name: found } = yield* tasks.find(name, caller.projectId);
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const started = yield* tasks.run(
        { task: { projectId, name: found }, values, stepwise: false },
        {
          threadId: caller.id,
          title: caller.title,
          instanceId: caller.modelSelection.instanceId,
          ownControlLoaded: scope.ownComputerControl ?? false,
          latestUserAuthoredMessageAt: caller.latestUserAuthoredMessageAt ?? null,
        },
      );
      return yield* tasks.settled(started.id, caller.id);
    }),
  ),
});
