import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isWorkflowPlan,
  type Plan,
  type PlanAppResult,
  type PlanRun,
} from "@t3tools/contracts/commander";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { PlanCard } from "./PlanCard";

const at = "2026-12-31T10:00:00.000Z";
const plan = (fields: Partial<Plan> = {}): Plan => ({
  planId: "plan",
  threadId: ThreadId.make("chat"),
  state: "draft",
  version: 1,
  body: {
    title: "Keep the apps on the newest price library",
    when: { project: ProjectId.make("price"), branch: "main" as never, commits: "pushed" },
    task: "Bring the app to this version.",
    apps: [{ project: ProjectId.make("shop"), name: "Shop", checks: ["npm test"] }],
    agent: { instanceId: ProviderInstanceId.make("codex"), model: "test-model" },
    mode: "auto-accept-edits",
    limits: { atOnce: 2, minutes: 30, runsPerDay: 4 },
  },
  approved: null,
  look: null,
  runs: [],
  updatedAt: at,
  ...fields,
});
const result = (fields: Partial<PlanAppResult>): PlanAppResult => ({
  project: ProjectId.make("shop"),
  name: "Shop",
  status: "passed",
  problem: null,
  detail: null,
  base: null,
  commit: null,
  threadId: ThreadId.make("shop-chat"),
  before: [],
  after: [],
  changedTests: [],
  files: 1,
  ...fields,
});
const run = (apps: ReadonlyArray<PlanAppResult>, fields: Partial<PlanRun> = {}): PlanRun => ({
  runId: "run",
  version: 1,
  kind: "run",
  from: "a",
  to: "b",
  state: "ended",
  startedAt: at,
  endedAt: at,
  apps,
  ...fields,
});
const card = (shown: Plan, props: Partial<ComponentProps<typeof PlanCard>> = {}) => (
  <PlanCard
    environmentId={EnvironmentId.make("local")}
    plan={shown}
    workflows
    mayApprove
    canAct
    onAction={vi.fn()}
    onChange={vi.fn()}
    onTurnOnWorkflows={vi.fn()}
    onOpenThread={vi.fn()}
    {...props}
  />
);

it("shows a new plan open, with what it runs and its three actions", async () => {
  const onAction = vi.fn();
  const onChange = vi.fn();
  await using screen = await render(card(plan(), { onAction, onChange }));
  await expect.element(screen.getByText("npm test")).toBeVisible();
  await screen.getByRole("button", { name: "Try once" }).click();
  await screen.getByRole("button", { name: "Change" }).click();
  await screen.getByRole("button", { name: "Turn on" }).click();
  expect(onAction.mock.calls).toEqual([["try"], ["turn-on"]]);
  expect(onChange).toHaveBeenCalledOnce();
});

it("gives an app of unknown origin a way to ask, and none to approve", async () => {
  const onAsk = vi.fn();
  await using screen = await render(
    card(plan(), { mayApprove: false, ask: "possible", onAsk, workflows: false }),
  );
  await expect.element(screen.getByText(/does not know that this app is yours/)).toBeVisible();
  await expect.element(screen.getByText("Plans need Workflows, which are off.")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Turn on", exact: true }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Try once" })).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Ask for permission" }).click();
  expect(onAsk).toHaveBeenCalledOnce();
  await screen.rerender(card(plan(), { mayApprove: false, ask: "sent" }));
  await expect.element(screen.getByText(/in the Fox window on the computer/)).toBeVisible();
});

it("shows everything that a yes covers, also the folders and the model's options", async () => {
  const base = plan().body;
  if (isWorkflowPlan(base)) throw new Error("Expected a cross-project plan");
  const body = {
    ...base,
    when: { ...base.when, folder: "/work/price" },
    apps: [{ ...base.apps[0]!, folder: "/work/bank" }],
    agent: { ...base.agent, options: [{ id: "effort", value: "xhigh" }] },
  };
  await using screen = await render(card(plan({ body })));
  for (const text of ["/work/price", "/work/bank", /effort: xhigh/u]) {
    await expect.element(screen.getByText(text)).toBeVisible();
  }
});

it("can stop a run that waits for workflows, and does not call it running", async () => {
  const shown = plan({ runs: [run([result({})], { kind: "try", state: "running" })] });
  await using screen = await render(card(shown, { workflows: false }));
  await screen.getByRole("button", { name: /Keep the apps/ }).click();
  await expect.element(screen.getByRole("button", { name: "Stop", exact: true })).toBeEnabled();
  await expect.element(screen.getByText("Trying once")).not.toBeInTheDocument();
});

it("does not blame the agent for a commit that it never named", async () => {
  const shown = plan({
    state: "off",
    runs: [run([result({ status: "not-finished", problem: "unnamed-commit" })])],
  });
  await using screen = await render(card(shown));
  await screen.getByRole("button", { name: /Keep the apps/ }).click();
  await screen.getByText("Not finished").click();
  await expect
    .element(screen.getByText("The agent made a commit but did not name it."))
    .toBeVisible();
});

it("says what to do when a project has another folder now", async () => {
  const shown = plan({
    state: "on",
    approved: { version: 1, at, by: "Fox" },
    look: { problem: "moved", misses: 1, held: false },
    runs: [run([result({ status: "not-finished", problem: "moved" })])],
  });
  await using screen = await render(card(shown));
  await screen.getByRole("button", { name: /Keep the apps/ }).click();
  await expect.element(screen.getByText(/^The project whose branch starts the plan/)).toBeVisible();
  await screen.getByText("Not finished").click();
  await expect.element(screen.getByText(/^The project has another folder now/)).toBeVisible();
});

it("holds the actions back until workflows are on", async () => {
  const onTurnOnWorkflows = vi.fn();
  await using screen = await render(card(plan(), { workflows: false, onTurnOnWorkflows }));
  await expect.element(screen.getByRole("button", { name: "Turn on", exact: true })).toBeDisabled();
  await screen.getByRole("button", { name: "Turn on Workflows" }).click();
  expect(onTurnOnWorkflows).toHaveBeenCalledOnce();
});

it("does not count changed tests as passed, and names them", async () => {
  const onOpenThread = vi.fn();
  const shown = plan({
    state: "on",
    approved: { version: 1, at, by: "Fox" },
    runs: [run([result({ status: "passed-tests-changed", changedTests: ["shop.test.ts"] })])],
  });
  await using screen = await render(card(shown, { onOpenThread }));
  await expect.element(screen.getByText("0 of 1 passed")).toBeVisible();
  await screen.getByRole("button", { name: /Keep the apps/ }).click();
  await screen.getByText("Checks passed, but tests or check settings were changed").click();
  await expect.element(screen.getByText("shop.test.ts")).toBeVisible();
  await screen.getByRole("button", { name: "Open chat" }).click();
  expect(onOpenThread).toHaveBeenCalledExactlyOnceWith("shop-chat");
});

it("says that only the checks were tried when the agent had nothing to do", async () => {
  const shown = plan({ runs: [run([result({ status: "unchanged" })], { kind: "try" })] });
  await using screen = await render(card(shown));
  await expect.element(screen.getByText(/so only the checks were tried/)).toBeVisible();
});

it("gives the walkthrough one mark for each button", async () => {
  const on = plan({
    state: "on",
    approved: { version: 1, kind: "run", label: "Fox", at } as never,
  });
  await using screen = await render(card(on));
  await screen.getByRole("button", { name: /newest price library/u }).click();
  await expect
    .element(screen.getByRole("button", { name: "Turn off" }))
    .toHaveAttribute("data-tour", "plan-off");
  expect(document.querySelector('[data-tour="plan-on"]')).toBeNull();
});

it("summarizes the current project and next waiting project from the run", async () => {
  const body = plan().body;
  const shown = plan({
    body: { ...body, limits: { ...body.limits, atOnce: 1 } },
    runs: [
      run(
        [
          result({}),
          result({ project: ProjectId.make("mobile"), name: "Mobile", status: "working" }),
          result({ project: ProjectId.make("web"), name: "Web", status: "waiting" }),
        ],
        { kind: "try", state: "running", endedAt: null },
      ),
    ],
  });
  await using screen = await render(card(shown, { startsOpen: false }));
  const header = screen.getByRole("button", { name: /Keep the apps/ });
  await expect
    .element(header.getByRole("status"))
    .toHaveTextContent("Project 2 of 3 · Mobile · Agent is working · Next: Web");
  await header.click();
  await expect.element(screen.getByRole("heading", { name: "Trial" })).toBeVisible();
});

it("names simultaneous projects without implying a single current project", async () => {
  const shown = plan({
    runs: [
      run(
        [
          result({ status: "checking-before" }),
          result({ project: ProjectId.make("mobile"), name: "Mobile", status: "working" }),
          result({ project: ProjectId.make("web"), name: "Web", status: "waiting" }),
        ],
        { kind: "try", state: "running", endedAt: null },
      ),
    ],
  });
  await using screen = await render(card(shown, { startsOpen: false }));
  const header = screen.getByRole("button", { name: /Keep the apps/ });
  await expect
    .element(header.getByRole("status"))
    .toHaveTextContent("2 projects active · Next: Web");
});

it("names the step at work, the next one and the steps that are done", async () => {
  const step = (id: string, name: string) => ({
    id,
    name,
    project: ProjectId.make("shop"),
    branch: "main" as never,
    task: `${name} the price list.`,
    mode: "full-access" as const,
    checks: [],
    agent: { instanceId: ProviderInstanceId.make("codex"), model: "test-model" },
  });
  const body: Plan["body"] = {
    kind: "workflow",
    title: "Keep the price list",
    order: "sequential",
    steps: [step("write", "Write"), step("review", "Review")],
    limits: { atOnce: 1, minutes: 30, runsPerDay: 4 },
  };
  const going = [
    result({ stepId: "write", name: "Write", status: "working" }),
    result({ stepId: "review", name: "Review", status: "waiting" }),
  ];
  const ended = going.map((app) => ({ ...app, status: "unchanged" as const }));
  const shown = (apps: ReadonlyArray<PlanAppResult>, state: PlanRun["state"]) =>
    plan({ body, runs: [run(apps, { state, endedAt: null })] });
  await using screen = await render(card(shown(going, "running"), { startsOpen: false }));
  const header = screen.getByRole("button", { name: /Keep the price list/ });
  await expect
    .element(header.getByRole("status"))
    .toHaveTextContent("Write · Agent is working · Next: Review");
  await screen.rerender(card(shown(ended, "ended"), { startsOpen: false }));
  await expect.element(header.getByText("2 of 2 done")).toBeVisible();
  await header.click();
  await expect.element(screen.getByText("Write the price list.")).toBeVisible();
  await expect.element(screen.getByText("Review", { exact: true })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Run again" })).toBeEnabled();
  await expect.element(screen.getByRole("button", { name: "Turn off" })).not.toBeInTheDocument();
  const onAction = vi.fn();
  await screen.rerender(card({ ...plan({ body }), asks: true }, { onAction }));
  await expect.element(header.getByRole("status")).toHaveTextContent("Needs your answer");
  await screen.getByRole("button", { name: "Start", exact: true }).click();
  expect(onAction).toHaveBeenCalledExactlyOnceWith("start");
  await expect.element(screen.getByRole("button", { name: "Try once" })).not.toBeInTheDocument();
});
