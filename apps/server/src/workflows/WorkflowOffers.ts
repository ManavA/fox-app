import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as RunNotices from "../orchestration-v2/runNotices.ts";

export class WorkflowOffers extends Context.Service<
  WorkflowOffers,
  {
    /**
     * Shows a card in the thread that turns workflows on and sends the agent on with its watch.
     * False when the thread has no active run to show it in.
     */
    readonly offer: (threadId: ThreadId) => Effect.Effect<boolean>;
  }
>()("t3/workflows/WorkflowOffers") {}

export const layer = Layer.effect(
  WorkflowOffers,
  Effect.map(RunNotices.make, (write) =>
    WorkflowOffers.of({
      offer: Effect.fn("WorkflowOffers.offer")((threadId) =>
        write(threadId, {
          signal: "workflows-off",
          level: "info",
          title: "Turn on Workflows",
          message:
            "Watching a page needs Workflows, which are off. Turn them on in Settings → Labs, then tell the agent to go on.",
          turnOn: "workflows",
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.as(Effect.logWarning("workflows.offer-failed", { threadId, cause }), false),
          ),
        ),
      ),
    }),
  ),
);
