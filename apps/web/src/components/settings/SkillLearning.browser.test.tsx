import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { SkillImprovementView } from "@t3tools/contracts/savedSkills";
import { expect, it, vi } from "vite-plus/test";

import "../../index.css";
import { render } from "../../../test/render";
import { SkillLearningSections } from "./SkillLearning";

const environmentId = EnvironmentId.make("environment");
const proposal = {
  id: "1",
  projectId: ProjectId.make("project"),
  name: "check-fixtures",
  evidence: [],
  baseline: 0,
  candidate: 0,
  status: "waiting" as const,
};

const rule = {
  id: "abc123456789012345678901",
  project: "Release tools",
  text: "If node --test release.test.mjs fails, fix the reported error before running it again.",
  effect: "insufficient" as const,
  disabled: false,
  on: false,
  source: "repository" as const,
  threadId: ThreadId.make("source"),
};
const tests = {
  allowed: false,
  improveWriter: false,
  local: false,
  minutesPerRun: 5,
  runsPerWeek: 40,
  usedThisWeek: 0,
};

async function renderPage(view: SkillImprovementView) {
  const onMode = vi.fn();
  const onAction = vi.fn();
  const ui = (next: SkillImprovementView) => (
    <SkillLearningSections
      environmentId={environmentId}
      view={next}
      onMode={onMode}
      onAction={onAction}
    />
  );
  const screen = await render(ui(view));
  return Object.assign(screen, {
    onMode,
    onAction,
    show: (next: SkillImprovementView) => screen.rerender(ui(next)),
  });
}

it("shows one sentence while off, and one switch turns learning on", async () => {
  await using screen = await renderPage({ mode: "off", entries: [] });
  await expect
    .element(screen.getByText("When a check fails, Fox suggests a rule here and waits for you."))
    .toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Advanced" })).not.toBeInTheDocument();
  await screen.getByRole("switch", { name: "Recursive learning and self-improvement" }).click();
  expect(screen.onMode).toHaveBeenCalledWith("ask");
});

it("shows the right row for a rule that is turned on, used and undone", async () => {
  await using screen = await renderPage({ mode: "ask", entries: [], lessons: [rule] });
  await expect.element(screen.getByRole("heading", { name: "Suggested rules" })).toBeVisible();
  await expect.element(screen.getByText("Not tested", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Contains a file name from the project")).toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "Open its chat" }))
    .toHaveAttribute("href", "/environment/source");
  await screen.getByRole("button", { name: "Use it", exact: false }).click();
  expect(screen.onAction).toHaveBeenLastCalledWith({ id: rule.id, action: "use-lesson" });

  const uses = { given: 4, givenFailures: 1, heldOut: 2, heldOutFailures: 2 };
  await screen.show({
    mode: "ask",
    entries: [],
    lessons: [{ ...rule, on: true, effect: "helped", uses }],
  });
  await expect.element(screen.getByRole("heading", { name: "Rules in use" })).toBeVisible();
  await expect
    .element(
      screen.getByText("The check failed in 1 of 4 chats with it, and in 2 of 2 without it."),
    )
    .toBeVisible();
  await screen.getByRole("button", { name: "Undo", exact: false }).click();
  expect(screen.onAction).toHaveBeenLastCalledWith({ id: rule.id, action: "disable-lesson" });

  await screen.show({ mode: "ask", entries: [], lessons: [{ ...rule, disabled: true }] });
  await expect
    .element(screen.getByRole("heading", { name: "Rules in use" }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Advanced" }).click();
  await expect.element(screen.getByRole("heading", { name: "Removed rules" })).toBeVisible();
  await screen.getByRole("button", { name: "Clear", exact: false }).click();
  expect(screen.onAction).toHaveBeenLastCalledWith({ id: rule.id, action: "forget-lesson" });
});

it("offers a tested skill change with its source, and Undo for one in use", async () => {
  const change = { ...proposal, removed: "Run the smoke test.", added: "Run every test." };
  await using screen = await renderPage({
    mode: "ask",
    entries: [
      { ...change, status: "ready", baseline: 0, candidate: 4, total: 4, testedOn: "made-up" },
      { ...proposal, id: "2", name: "release-notes", status: "kept" },
    ],
  });
  await expect.element(screen.getByText("Before: Run the smoke test.")).toBeVisible();
  await expect.element(screen.getByText("After: Run every test.")).toBeVisible();
  await expect.element(screen.getByText("Tested on made-up faults: 4 of 4")).toBeVisible();
  await expect.element(screen.getByText("Without it: 0 of 4")).toBeVisible();
  await screen.getByRole("button", { name: "Use it", exact: false }).click();
  await screen.getByRole("button", { name: "Leave", exact: false }).click();
  await screen.getByRole("button", { name: "Undo", exact: false }).click();
  expect(screen.onAction.mock.calls).toEqual([
    [{ id: "1", action: "keep" }],
    [{ id: "1", action: "dismiss" }],
    [{ id: "2", action: "undo" }],
  ]);
});

it("offers an untested skill change, and a test only once tests are allowed", async () => {
  await using screen = await renderPage({
    mode: "ask",
    entries: [proposal],
    tests: { ...tests, pastTasks: 3 },
    localModel: "small:1b",
    unavailable: "bubblewrap",
  });
  await expect.element(screen.getByText("Not tested", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Try it", exact: false }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Use it", exact: false }).click();
  expect(screen.onAction).toHaveBeenLastCalledWith({ id: "1", action: "keep" });
  await screen.getByRole("button", { name: "Advanced" }).click();
  await expect
    .element(screen.getByText("Tasks to test with: 3 from past work, 0 with made-up faults."))
    .toBeVisible();
  await expect
    .element(
      screen.getByText("Uses your Codex subscription: at most 40 runs a week, 5 minutes each."),
    )
    .toBeVisible();
  await expect
    .element(screen.getByRole("switch", { name: "Improve how Fox writes changes" }))
    .toHaveAttribute("aria-disabled", "true");
  await screen.getByRole("switch", { name: "Test skill changes" }).click();
  expect(screen.onAction).toHaveBeenLastCalledWith({ id: "0", action: "allow-tests" });
  await screen.getByRole("switch", { name: "Test with the local model" }).click();
  expect(screen.onAction).toHaveBeenLastCalledWith({ id: "0", action: "test-locally" });

  await screen.show({
    mode: "ask",
    entries: [proposal],
    tests: { ...tests, allowed: true },
    unavailable: "bubblewrap",
  });
  await expect.element(screen.getByText("Bubblewrap is unavailable.")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Try it", exact: false })).toBeDisabled();
});

it("shows writer versions in family order and undoes the active one", async () => {
  const writer = {
    ...proposal,
    name: "lesson-writer",
    status: "kept" as const,
    writer: true,
    verdict: "kept" as const,
    candidate: 12,
    total: 12,
  };
  await using screen = await renderPage({
    mode: "automatic",
    entries: [
      { ...writer, id: "2", parentId: "1", depth: 2, summary: "Use check failures." },
      { ...writer, id: "1", depth: 1, summary: "Use recorded evidence." },
    ],
  });
  await screen.getByRole("button", { name: "Advanced" }).click();
  await expect.element(screen.getByText("lesson-writer: Use check failures.")).toBeVisible();
  const rows = screen.getByRole("listitem").elements();
  expect(rows.map((row) => row.id)).toEqual(["skill-learning-1", "skill-learning-2"]);
  await screen.getByRole("button", { name: "Undo", exact: false }).click();
  expect(screen.onAction).toHaveBeenCalledWith({ id: "2", action: "undo" });
});

it("says why a test could not run, and what decided one that did", async () => {
  await using screen = await renderPage({
    mode: "ask",
    entries: [{ ...proposal, problem: "usage-limit" }],
    tests: { ...tests, allowed: true },
  });
  await expect
    .element(screen.getByText("The last test could not run: The Codex usage limit is reached."))
    .toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Try it", exact: false })).toBeEnabled();
  const decided = { measure: { by: "work", count: 9, of: 10, percent: -30 } } as const;
  await screen.show({
    mode: "ask",
    entries: [{ ...proposal, status: "ready", verdict: "kept", ...decided }],
  });
  await expect
    .element(screen.getByText("Same result with 30% less work in 9 of 10 tasks"))
    .toBeVisible();
  const costly = { ...decided, measure: { ...decided.measure, percent: 40 } };
  await screen.show({
    mode: "ask",
    entries: [{ ...proposal, status: "ready", verdict: "costs-more", ...costly }],
  });
  await expect.element(screen.getByText("Costs more")).toBeVisible();
});
