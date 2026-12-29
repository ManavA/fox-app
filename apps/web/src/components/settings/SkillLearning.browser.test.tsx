import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { SkillLearningRows } from "./SkillLearning";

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

it("hides work while off and offers the opt-in modes", async () => {
  const onMode = vi.fn();
  const onAction = vi.fn();
  await using off = await render(
    <SkillLearningRows
      environmentId={environmentId}
      view={{ mode: "off", entries: [proposal] }}
      onMode={onMode}
      onAction={onAction}
    />,
  );
  await expect.element(off.getByText("What Fox learned")).not.toBeInTheDocument();
  await off
    .getByRole("combobox", { name: "Recursive learning and self-improvement" })
    .selectOptions("ask");
  expect(onMode).toHaveBeenCalledWith("ask");
});

it("shows the empty learning list after opt-in", async () => {
  await using screen = await render(
    <SkillLearningRows
      environmentId={environmentId}
      view={{ mode: "automatic", entries: [] }}
      onMode={() => {}}
      onAction={() => {}}
    />,
  );
  await expect.element(screen.getByText("What Fox learned")).toBeVisible();
  await expect.element(screen.getByText("Nothing yet")).toBeVisible();
});

it("offers trial and approval in order and shows measured checks for kept work", async () => {
  const onAction = vi.fn();
  await using screen = await render(
    <SkillLearningRows
      environmentId={environmentId}
      view={{
        mode: "ask",
        entries: [
          proposal,
          {
            ...proposal,
            id: "2",
            status: "kept",
            baseline: 4,
            candidate: 8,
            total: 8,
            summary: "Fox added the fixture check.",
          },
        ],
      }}
      onAction={onAction}
      onMode={() => {}}
    />,
  );
  await expect.element(screen.getByText("What Fox learned")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Keep" })).toBeDisabled();
  await screen.getByRole("button", { name: "Try it" }).click();
  expect(onAction).toHaveBeenCalledWith({ id: "1", action: "try" });
  await expect.element(screen.getByText("Fox added the fixture check.")).toBeVisible();
  await expect.element(screen.getByText("4 of 8 checks before, 8 of 8 after")).toBeVisible();
  await screen.getByRole("button", { name: "Undo" }).click();
  expect(onAction).toHaveBeenCalledWith({ id: "2", action: "undo" });
});

it("shows the host's reason and disables the trial while learning is unavailable", async () => {
  await using screen = await render(
    <SkillLearningRows
      environmentId={environmentId}
      view={{ mode: "ask", entries: [proposal], unavailable: "bubblewrap" }}
      onMode={() => {}}
      onAction={() => {}}
    />,
  );
  await expect.element(screen.getByText("Bubblewrap is unavailable.")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Try it" })).toBeDisabled();
});

it("says that a rule is untested and where it comes from before the person uses it", async () => {
  const onAction = vi.fn();
  const waiting = {
    id: "abc123456789012345678901",
    project: "Release tools",
    text: "If node --test release.test.mjs fails, fix the reported error before running it again.",
    effect: "insufficient" as const,
    disabled: false,
    on: false,
    tested: false,
    source: "repository" as const,
    threadId: ThreadId.make("source"),
  };
  const used = { ...waiting, id: "bbc123456789012345678901", on: true, text: "Used rule" };
  const removed = {
    ...waiting,
    id: "cbc123456789012345678901",
    disabled: true,
    removing: true,
    text: "Removed rule",
  };
  await using screen = await render(
    <SkillLearningRows
      environmentId={environmentId}
      view={{ mode: "ask", entries: [], lessons: [waiting, used, removed] }}
      onMode={() => {}}
      onAction={onAction}
    />,
  );
  const [first, second, third] = [0, 1, 2].map((index) => screen.getByRole("listitem").nth(index));
  await expect
    .element(
      first!.getByText("Waiting for you · Not tested · Contains a file name from the project", {
        exact: false,
      }),
    )
    .toBeVisible();
  await expect
    .element(first!.getByRole("link", { name: "Open its chat" }))
    .toHaveAttribute("href", "/environment/source");
  await expect.element(second!.getByText("In use · Not tested", { exact: false })).toBeVisible();
  await expect
    .element(third!.getByText("The copy in FoxDB goes when FoxDB is available.", { exact: false }))
    .toBeVisible();
  await first!.getByRole("button", { name: "Use it" }).click();
  await second!.getByRole("button", { name: "Undo" }).click();
  await third!.getByRole("button", { name: "Forget" }).click();
  expect(onAction.mock.calls).toEqual([
    [{ id: waiting.id, action: "use-lesson" }],
    [{ id: used.id, action: "disable-lesson" }],
    [{ id: removed.id, action: "forget-lesson" }],
  ]);
});

it("shows the possible use before tests are turned on, and what a skill change replaces", async () => {
  const onAction = vi.fn();
  await using screen = await render(
    <SkillLearningRows
      environmentId={environmentId}
      view={{
        mode: "ask",
        entries: [{ ...proposal, removed: "Run the smoke test.", added: "Run every test." }],
        tests: {
          allowed: false,
          improveWriter: false,
          local: false,
          minutesPerRun: 5,
          runsPerWeek: 40,
          usedThisWeek: 0,
        },
        localModel: "small:1b",
      }}
      onMode={() => {}}
      onAction={onAction}
    />,
  );
  await expect
    .element(
      screen.getByText("Uses your Codex subscription: at most 40 runs a week, 5 minutes each."),
    )
    .toBeVisible();
  await expect.element(screen.getByText("Before: Run the smoke test.")).toBeVisible();
  await expect.element(screen.getByText("After: Run every test.")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Try it" })).toBeDisabled();
  await expect
    .element(screen.getByRole("button", { name: "Improve how Fox writes changes: Turn on" }))
    .toBeDisabled();
  await screen.getByRole("button", { name: "Test changes on past tasks: Turn on" }).click();
  expect(onAction).toHaveBeenCalledWith({ id: "0", action: "allow-tests" });
  await expect
    .element(screen.getByText("Runs Codex with small:1b, not your subscription."))
    .toBeVisible();
  await screen.getByRole("button", { name: "Test with the local model: Turn on" }).click();
  expect(onAction).toHaveBeenLastCalledWith({ id: "0", action: "test-locally" });
});

it("shows writer lineage and undoes the active writer", async () => {
  const onAction = vi.fn();
  const writer = {
    ...proposal,
    name: "lesson-writer",
    status: "kept" as const,
    writer: true,
    verdict: "kept" as const,
    candidate: 12,
    total: 12,
  };
  await using screen = await render(
    <SkillLearningRows
      environmentId={environmentId}
      view={{
        mode: "automatic",
        entries: [
          { ...writer, id: "2", parentId: "1", depth: 2, summary: "Use check failures." },
          { ...writer, id: "1", depth: 1, summary: "Use recorded evidence." },
        ],
      }}
      onMode={() => {}}
      onAction={onAction}
    />,
  );
  const rows = screen.getByRole("listitem").elements();
  expect(rows.map((row) => row.id)).toEqual(["skill-learning-1", "skill-learning-2"]);
  await expect
    .element(screen.getByText("Version 2 · lesson-writer · Use check failures."))
    .toBeVisible();
  await screen.getByRole("button", { name: "Undo" }).click();
  expect(onAction).toHaveBeenCalledWith({ id: "2", action: "undo" });
});
