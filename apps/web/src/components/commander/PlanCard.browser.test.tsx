import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { Plan, PlanAppResult, PlanRun } from "@t3tools/contracts/commander";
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

it("gives an app that a command connected no way to approve, and says why", async () => {
  await using screen = await render(card(plan(), { mayApprove: false }));
  await expect.element(screen.getByText(/was connected by a command/)).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Turn on" })).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Try once" })).not.toBeInTheDocument();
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
