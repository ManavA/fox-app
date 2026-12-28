import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { SkillLearningRows } from "./SkillLearning";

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
      view={{ mode: "ask", entries: [proposal], unavailable: "bubblewrap" }}
      onMode={() => {}}
      onAction={() => {}}
    />,
  );
  await expect.element(screen.getByText("Bubblewrap is unavailable.")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Try it" })).toBeDisabled();
});

it("shows measured lessons and lets the owner test, undo and forget", async () => {
  const onAction = vi.fn();
  const id = "abc123456789012345678901";
  await using screen = await render(
    <SkillLearningRows
      view={{
        mode: "ask",
        entries: [],
        localModel: "local-proof",
        lessons: [
          {
            id,
            project: "Release tools",
            text: "Run npm test before finishing.",
            effect: "insufficient",
            disabled: false,
          },
        ],
      }}
      onMode={() => {}}
      onAction={onAction}
    />,
  );
  await expect.element(screen.getByText("local-proof")).toBeVisible();
  await expect.element(screen.getByText("Release tools · Not enough data yet")).toBeVisible();
  await screen.getByRole("button", { name: "Test" }).click();
  await screen.getByRole("button", { name: "Undo" }).click();
  await screen.getByRole("button", { name: "Forget" }).click();
  expect(onAction.mock.calls).toEqual([
    [{ id: "0", action: "test-model" }],
    [{ id, action: "disable-lesson" }],
    [{ id, action: "forget-lesson" }],
  ]);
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
