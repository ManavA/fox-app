import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { Swarm, SwarmWorker } from "@t3tools/contracts/swarm";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { RaceCard } from "./RaceCard";

const environmentId = EnvironmentId.make("environment");
const leadThreadId = ThreadId.make("lead");
const createdAt = "2026-01-01T00:00:00.000Z";
const worker = (workerId: string, model: string): SwarmWorker => ({
  workerId,
  title: "Fix the test",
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

it("compares the finished agents and offers both reviewing and keeping a result", async () => {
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
        a: { checks: "passed", failedChecks: [], callers: 0, files: 1, lines: 2 },
        b: { checks: "failed", failedChecks: ["unit"], callers: null, files: 2, lines: 7 },
      },
      suggestion: { workerId: "a", reason: "checks-passed" },
      kept: null,
      canUndo: false,
      cleanupPending: false,
      undone: false,
    },
  };
  const onAction = vi.fn();
  const onSeeChanges = vi.fn();
  await using screen = await render(
    <RaceCard group={group} canKeep busy={false} onAction={onAction} onSeeChanges={onSeeChanges} />,
  );
  await expect.element(screen.getByText("Checks passed", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Checks failed: unit")).toBeVisible();
  await expect.element(screen.getByText("Finished checking the fix.").first()).toBeVisible();
  await expect.element(screen.getByText("Usage limit reached.")).toBeVisible();
  await screen.getByRole("button", { name: "See changes" }).first().click();
  await screen.getByRole("button", { name: "Keep this one" }).first().click();
  expect(onSeeChanges).toHaveBeenCalledWith(group.workers[0]);
  expect(onAction).toHaveBeenCalledWith({ type: "keep", workerId: "a", discard: false });
});
