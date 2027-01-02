import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  ACROSS_PROJECTS,
  AgentEnd,
  AgentReport,
  Begun,
  type PlanRunsService,
  Prepared,
} from "../commander/PlanRuns.ts";
import { resultKey } from "../commander/PlanStore.ts";
import { agent } from "./workflowAgent.ts";
import { agentMessageId } from "./WorkflowAgents.ts";
import { step, stop, tags, title, workflow, type WorkflowDefinition } from "./workflow.ts";

/**
 * The built-in recipe of every plan. It is not a file in the workflows folder: a plan's yes covers
 * what this does, so nothing there may change it.
 */
export const acrossProjects = (plans: PlanRunsService): WorkflowDefinition =>
  workflow(
    ACROSS_PROJECTS,
    {
      version: 1,
      payload: Schema.Struct({ run: Schema.String }),
      onEnd: ({ run }, end) => plans.finish(run, end.id, end.reason ?? null),
    },
    Effect.fn(function* (payload, run) {
      const plan = yield* step("begin", { returns: Begun }, plans.begin(payload.run, run.id));
      if (plan.refused !== null) return yield* stop(plan.refused);
      yield* title(plan.title);
      yield* tags(["plan"]);
      yield* Effect.forEach(
        plan.apps,
        Effect.fnUntraced(function* (app) {
          if (!(yield* plans.mayStartAgent(payload.run, run.id))) return;
          const key = resultKey(app);
          const label = app.stepId ?? app.name;
          const { start } = yield* step(
            `before ${label}`,
            { returns: Prepared },
            plans.prepare(payload.run, key),
          );
          // A resumed run can replay the prepared work after the plan was stopped.
          if (start === null || !(yield* plans.mayStartAgent(payload.run, run.id))) return;
          // The first turn's message names the chat, so its link is there while the agent works.
          yield* plans.working(payload.run, key, agentMessageId(`${run.id}/work ${label}/0`));
          const done = yield* agent.try(`work ${label}`, {
            project: app.project,
            title: app.stepId === undefined ? `${plan.title}: ${app.name}` : app.name,
            brief: start.brief,
            model: app.agent ?? (plan.model as unknown as ModelSelection),
            runtimeMode: app.mode ?? (plan.mode as RuntimeMode),
            workspace: { type: "worktree", baseRef: start.base },
            timeout: `${plan.minutes} minutes`,
            returns: AgentReport,
          });
          const end: AgentEnd = {
            threadId: done.thread?.threadId ?? null,
            report: done.outcome === "done" ? done.value : null,
            reason: done.outcome === "failed" ? done.reason : null,
          };
          yield* step(
            `check ${label}`,
            { returns: Schema.Void },
            plans.settle(payload.run, key, end),
          );
        }),
        { concurrency: plan.atOnce, discard: true },
      );
    }),
  );
