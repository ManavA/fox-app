import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { Plan, PlanAppResult, PlanRun } from "@t3tools/contracts/commander";
import { expect, it } from "vite-plus/test";

import { planNeedsApproval, planPassed, planProblem, planResults, planView } from "./plans.ts";

const plan = (fields: Partial<Plan>): Plan => ({
  planId: "plan",
  threadId: null,
  state: "on",
  version: 1,
  body: {} as Plan["body"],
  approved: { version: 1, at: "", by: "" },
  look: null,
  runs: [],
  updatedAt: "",
  ...fields,
});
const run = (kind: PlanRun["kind"], state: PlanRun["state"]): PlanRun => ({
  runId: "run",
  version: 1,
  kind,
  from: "a",
  to: "b",
  state,
  startedAt: "",
  endedAt: null,
  apps: [],
});
const look = { problem: null, misses: 0, held: false };

it("shows what a plan does now before what it is set to", () => {
  expect(planView(plan({ runs: [run("try", "queued")], state: "draft" }))).toBe("trying");
  expect(planView(plan({ runs: [run("run", "running")] }))).toBe("running");
  expect(planView(plan({ runs: [run("run", "ended")] }))).toBe("on");
  expect(planView(plan({ state: "paused" }))).toBe("paused");
  expect(planView(plan({}), false)).toBe("blocked");
  expect(planView(plan({ runs: [run("run", "running")] }), false)).toBe("blocked");
});

it("tells of a branch that cannot be read from the second miss on, and only while on", () => {
  const missed = (misses: number) => ({ ...look, problem: "unreachable" as const, misses });
  expect(planView(plan({ look: missed(1) }))).toBe("on");
  expect(planView(plan({ look: missed(2) }))).toBe("blocked");
  expect(planProblem(plan({ look: missed(2), state: "off" }))).toBeNull();
  expect(planView(plan({ look: { ...look, held: true } }))).toBe("blocked");
});

it("counts no pass with changed tests as done", () => {
  const statuses = ["passed", "unchanged", "passed-tests-changed", "failed"] as const;
  expect(
    planPassed(
      statuses.map((status) => ({ status, project: ProjectId.make(status) }) as PlanAppResult),
    ),
  ).toBe(2);
});

it("asks again for a version that nobody turned on", () => {
  expect(planNeedsApproval(plan({}))).toBe(false);
  expect(planNeedsApproval(plan({ version: 2 }))).toBe(true);
  expect(planNeedsApproval(plan({ state: "draft", approved: null }))).toBe(true);
});

it("shows the newest result of each project, whatever run it came from", () => {
  const app = (name: string, status: PlanAppResult["status"]) =>
    ({ project: ProjectId.make(name), status }) as PlanAppResult;
  const first = {
    ...run("run", "ended"),
    apps: [app("shop", "passed"), app("reports", "unreachable"), app("left-out", "passed")],
  };
  const later = { ...run("run", "ended"), apps: [app("reports", "unchanged")] };
  const body = {
    ...plan({}).body,
    apps: [app("shop", "passed"), app("reports", "passed")],
  } as unknown as Plan["body"];
  const shown = (runs: PlanRun[]) =>
    planResults(plan({ runs, body })).map(({ project, status }) => `${project} ${status}`);
  const both = ["shop passed", "reports unchanged"];
  expect(shown([later, first])).toEqual(both);
  // Turned on as a new version before it came back, or after a commit that was passed over.
  expect(shown([{ ...later, version: 2 }, first])).toEqual(both);
  expect(shown([{ ...later, to: "c" }, first])).toEqual(both);
  expect(shown([{ ...later, kind: "try" }, first])).toEqual(["reports unchanged"]);
  expect(shown([])).toEqual([]);
});

it("keeps the writer and reviewer results in step order when they share a project", () => {
  const project = ProjectId.make("shop");
  const body = {
    kind: "workflow",
    steps: [{ id: "write" }, { id: "review" }],
  } as unknown as Plan["body"];
  const write = { project, stepId: "write", status: "passed" } as PlanAppResult;
  const review = { project, stepId: "review", status: "waiting" } as PlanAppResult;
  const active = { ...run("run", "running"), apps: [review, write] };
  expect(planResults(plan({ body, runs: [active] }))).toEqual([write, review]);
});
