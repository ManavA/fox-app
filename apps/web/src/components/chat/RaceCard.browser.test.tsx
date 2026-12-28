import "../../index.css";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { Swarm, SwarmWorker } from "@t3tools/contracts/swarm";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { RaceCard } from "./RaceCard";
import { RaceResultCard } from "./ThreadRaces";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
const environmentId = EnvironmentId.make("environment");
const leadThreadId = ThreadId.make("lead");
const createdAt = "2026-01-01T00:00:00.000Z";
const worker = (workerId: string, model: string): SwarmWorker => ({
  workerId,
  title: model,
  state: "done",
  reason: null,
  depth: 1,
  parentThreadId: leadThreadId,
  environmentId,
  machine: null,
  pendingRequest: null,
  threadId: ThreadId.make(workerId),
  taskId: null,
  provider: "codex",
  model,
  branch: null,
  lastLine: "Finished checking the fix.",
  changedFiles: null,
  createdAt,
  startedAt: createdAt,
  endedAt: "2026-01-01T00:00:04.000Z",
});

const group: Swarm = {
  swarmId: "race",
  title: "Fix the test",
  leadThreadId,
  environmentId,
  createdAt,
  stoppedAt: null,
  counts: { queued: 0, working: 0, blocked: 0, done: 2, failed: 1, stopped: 0 },
  waitingFor: null,
  workers: [
    worker("a", "Sol"),
    worker("b", "Luna"),
    { ...worker("c", "Third"), state: "failed", reason: "Usage limit reached." },
  ],
  race: {
    results: {
      a: {
        checks: "passed",
        checkCommands: ["npm test"],
        failedChecks: [],
        callers: null,
        files: 1,
        lines: 2,
      },
      b: { checks: "failed", failedChecks: ["unit"], callers: null, files: 2, lines: 7 },
    },
    suggestion: { workerId: "a", reason: "checks-passed" },
    kept: null,
    canUndo: false,
    cleanupPending: false,
    undone: false,
  },
};
it("compares finished agents and offers both reviewing and keeping the result", async () => {
  const onAction = vi.fn();
  const onSeeChanges = vi.fn();
  await using screen = await render(
    <RaceCard group={group} canKeep busy={false} onAction={onAction} onSeeChanges={onSeeChanges} />,
  );
  await expect.element(screen.getByText("Checks passed: npm test", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Checks failed: unit")).toBeVisible();
  await expect.element(screen.getByText("Finished checking the fix.").first()).toBeVisible();
  await expect.element(screen.getByText("Usage limit reached.")).toBeVisible();
  const recommendation = screen.getByText("Passed checks", { exact: true }).element();
  const workerState = screen.getByText("Done", { exact: true }).first().element();
  const recommendationText = document.createRange();
  recommendationText.selectNode(recommendation.lastChild!);
  expect(recommendationText.getBoundingClientRect().top).toBeCloseTo(
    workerState.getBoundingClientRect().top,
    0,
  );
  await screen.getByRole("button", { name: "See changes" }).first().click();
  await screen.getByRole("button", { name: "Keep this one" }).first().click();
  expect(onSeeChanges).toHaveBeenCalledWith(group.workers[0]);
  expect(onAction).toHaveBeenCalledWith({ type: "keep", workerId: "a", discard: false });
});

it("shows a refusal and asks before deleting the named checkout", async () => {
  const act = vi
    .fn()
    .mockResolvedValueOnce({ error: "Checkout has changes." })
    .mockResolvedValueOnce({ value: { discardWorkerIds: ["b"] } });
  await using screen = await render(
    <>
      <RaceResultCard group={group} canKeep runAction={act} onSeeChanges={vi.fn()} />
      <ConfirmDialogHost />
    </>,
  );
  const keep = screen.getByRole("button", { name: "Keep this one" }).first();
  await keep.click();
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Checkout has changes.");
  await keep.click();
  const dialog = page.getByRole("alertdialog");
  await expect.element(dialog.getByRole("heading", { name: /Luna/ })).toBeVisible();
  await expect.element(dialog.getByRole("button", { name: "Cancel" })).toHaveFocus();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect.element(keep).toBeEnabled();
  expect(act).toHaveBeenCalledTimes(2);
  expect(act).toHaveBeenNthCalledWith(1, { type: "keep", workerId: "a", discard: false });
  expect(act).toHaveBeenNthCalledWith(2, { type: "keep", workerId: "a", discard: false });
});

it("offers Keep again for a surviving checkout after Undo", async () => {
  const onAction = vi.fn();
  await using screen = await render(
    <RaceCard
      group={{ ...group, race: { ...group.race!, undone: true, availableWorkerIds: ["b"] } }}
      canKeep
      busy={false}
      onAction={onAction}
      onSeeChanges={vi.fn()}
    />,
  );
  const keep = screen.getByRole("button", { name: "Keep this one" });
  await expect.element(keep).toBeVisible();
  await keep.click();
  expect(onAction).toHaveBeenCalledWith({ type: "keep", workerId: "b", discard: false });
});
