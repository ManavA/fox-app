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
import { agent } from "./workflowAgent.ts";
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
          const { start } = yield* step(
            `before ${app.project}`,
            { returns: Prepared },
            plans.prepare(payload.run, app.project),
          );
          if (start === null) return;
          const done = yield* agent.try(`work ${app.project}`, {
            project: app.project,
            title: `${plan.title}: ${app.name}`,
            brief: start.brief,
            model: plan.model as unknown as ModelSelection,
            runtimeMode: plan.mode as RuntimeMode,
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
            `check ${app.project}`,
            { returns: Schema.Void },
            plans.settle(payload.run, app.project, end),
          );
        }),
        { concurrency: plan.atOnce, discard: true },
      );
    }),
  );
