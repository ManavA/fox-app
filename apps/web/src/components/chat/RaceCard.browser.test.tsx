import "../../index.css";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useState } from "react";
import type { Swarm, SwarmWorker } from "@t3tools/contracts/swarm";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { fakeTimers, render } from "../../../test/render";
import { ChatProgress } from "./ChatProgress";
import { RaceCard } from "./RaceCard";
import { RaceResultCard, ThreadRaces } from "./ThreadRaces";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { refreshTheme } from "~/hooks/useTheme";
import { previewThemePalette } from "~/themePalette";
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
it("expands known worker progress without assigning an order to parallel workers", async () => {
  using _clock = fakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:42.000Z"));
  const workers = [
    {
      ...worker("a", "Check the map"),
      state: "working" as const,
      startedAt: createdAt,
      endedAt: null,
      lastLine: "Checking the route.",
    },
    {
      ...worker("b", "Read the notes"),
      state: "queued" as const,
      startedAt: null,
      endedAt: null,
      lastLine: null,
    },
    worker("c", "Collect the files"),
  ];
  const swarm = {
    ...group,
    race: { ...group.race!, results: {}, suggestion: null },
    workers,
    counts: { queued: 1, working: 1, blocked: 0, done: 1, failed: 0, stopped: 0 },
  };
  const pictures = import.meta.env.VITE_PROGRESS_PICTURES;
  const width = window.innerWidth;
  const height = window.innerHeight;
  await using _viewport = { [Symbol.asyncDispose]: () => page.viewport(width, height) };
  function Progress() {
    const [open, setOpen] = useState(false);
    return (
      <div className="mx-auto w-full max-w-xl bg-background p-3 text-foreground">
        <ChatProgress
          thread={scopeThreadRef(environmentId, leadThreadId)}
          task={null}
          queued={0}
          queue={null}
          workers={[swarm]}
          renderWorkers={(groups) => (
            <ThreadRaces
              environmentId={environmentId}
              threadId={leadThreadId}
              swarms={groups}
              progressOnly
              onSeeChanges={vi.fn()}
              onOpen={vi.fn()}
            />
          )}
          workflow={null}
          open={open}
          onOpenChange={setOpen}
        />
      </div>
    );
  }
  await using screen = await render(<Progress />);
  const summary = screen.getByRole("button", { name: "1 agent works, 1 waits" });
  await expect.element(summary).toBeVisible();
  await expect.element(screen.getByText("Collect the files")).not.toBeInTheDocument();
  await summary.click();
  await expect.element(screen.getByText("Collect the files")).toBeVisible();

  if (pictures) {
    for (const [mode, width] of [
      ["light", 900],
      ["dark", 900],
      ["light", 390],
      ["dark", 390],
    ] as const) {
      previewThemePalette("system", mode);
      await page.viewport(width, 510);
      await page.screenshot({
        path: `${pictures}/workers-${mode}-${width}-open.png`,
        scale: "css",
      } as never);
      await summary.click();
      await page.screenshot({
        path: `${pictures}/workers-${mode}-${width}.png`,
        scale: "css",
      } as never);
      await summary.click();
    }
    refreshTheme();
  }
});

it("compares finished agents and offers both reviewing and keeping the result", async () => {
  const onAction = vi.fn();
  const onSeeChanges = vi.fn();
  await using screen = await render(
    <RaceCard
      group={group}
      canKeep
      busy={false}
      onAction={onAction}
      onSeeChanges={onSeeChanges}
      onOpen={vi.fn()}
      onStop={vi.fn()}
    />,
  );
  await expect.element(screen.getByText("Checks passed: npm test", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Checks failed: unit")).toBeVisible();
  await expect.element(screen.getByText("Fastest", { exact: true })).not.toBeInTheDocument();
  await expect.element(screen.getByText("Finished checking the fix.").first()).toBeVisible();
  await expect.element(screen.getByText("Usage limit reached.")).toBeVisible();
  const recommendation = screen.getByText("Passed checks", { exact: true }).element();
  const workerState = screen.getByText("Finished", { exact: true }).first().element();
  const recommendationText = document.createRange();
  recommendationText.selectNode(recommendation.lastChild!);
  // Both share one baseline; their tops differ by a few pixels with other fonts.
  expect(
    Math.abs(
      recommendationText.getBoundingClientRect().top - workerState.getBoundingClientRect().top,
    ),
  ).toBeLessThan(5);
  await screen.getByRole("button", { name: "See changes" }).first().click();
  await screen.getByRole("button", { name: "Keep this one" }).first().click();
  expect(onSeeChanges).toHaveBeenCalledWith(group.workers[0]);
  expect(onAction).toHaveBeenCalledWith({ type: "keep", workerId: "a", discard: false });
});

it("says which folder stays and for which files", async () => {
  const keptFolders = [{ workerId: "b", files: [".env"] }];
  await using screen = await render(
    <RaceCard
      group={{ ...group, race: { ...group.race!, kept: "a", keptFolders } }}
      canKeep
      busy={false}
      onAction={vi.fn()}
      onSeeChanges={vi.fn()}
      onOpen={vi.fn()}
      onStop={vi.fn()}
    />,
  );
  await expect.element(screen.getByText("Folder kept. Only it has: .env")).toBeVisible();
});

it("shows a refusal and asks before deleting the named folder copy", async () => {
  const act = vi
    .fn()
    .mockResolvedValueOnce({ error: "The folder has changes." })
    .mockResolvedValueOnce({ value: { discardWorkerIds: ["b"] } });
  await using screen = await render(
    <>
      <RaceResultCard
        group={group}
        canKeep
        runAction={act}
        onSeeChanges={vi.fn()}
        onOpen={vi.fn()}
        onStop={vi.fn()}
      />
      <ConfirmDialogHost />
    </>,
  );
  const keep = screen.getByRole("button", { name: "Keep this one" }).first();
  await keep.click();
  await expect.element(screen.getByRole("alert")).toHaveTextContent("The folder has changes.");
  await keep.click();
  const dialog = page.getByRole("alertdialog");
  await expect
    .element(dialog.getByText(/1 file from Sol goes into the project folder\./))
    .toBeVisible();
  await expect
    .element(dialog.getByText(/The changes and folder copies of Luna are deleted\./))
    .toBeVisible();
  await expect.element(dialog.getByRole("button", { name: "Cancel" })).toHaveFocus();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect.element(keep).toBeEnabled();
  expect(act).toHaveBeenCalledTimes(2);
  expect(act).toHaveBeenNthCalledWith(1, { type: "keep", workerId: "a", discard: false });
  expect(act).toHaveBeenNthCalledWith(2, { type: "keep", workerId: "a", discard: false });
});

const watch = {
  pid: 7,
  startedAt: "1",
  name: "python3 watch.py",
  command: "/usr/bin/python3 watch.py --all",
  chat: "Shop",
  since: "2026-01-01T00:00:00.000Z",
};

it("names the programs that still run and offers to stop them before an undo", async () => {
  const act = vi
    .fn()
    .mockResolvedValueOnce({ value: { programs: [watch] } })
    .mockResolvedValueOnce({ value: { programs: [watch] } })
    .mockResolvedValueOnce({ value: "done" });
  const kept = { ...group.race!, kept: "a", canUndo: true } as NonNullable<Swarm["race"]>;
  await using screen = await render(
    <>
      <RaceResultCard
        group={{ ...group, race: kept }}
        canKeep
        runAction={act}
        onSeeChanges={vi.fn()}
        onOpen={vi.fn()}
        onStop={vi.fn()}
      />
      <ConfirmDialogHost />
    </>,
  );
  const undo = screen.getByRole("button", { name: "Undo" });
  const dialog = page.getByRole("alertdialog");
  await undo.click();
  await expect.element(dialog.getByText("/usr/bin/python3 watch.py --all")).toBeVisible();
  await expect.element(dialog.getByText(/Chat “Shop”/)).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect.element(screen.getByRole("alert").getByText(/python3 watch\.py/)).toBeVisible();
  expect(act).toHaveBeenCalledTimes(1);

  await undo.click();
  await dialog.getByRole("button", { name: "Stop and undo" }).click();
  await expect.poll(() => act.mock.calls.length).toBe(3);
  expect(act).toHaveBeenLastCalledWith({
    type: "undo",
    programsAnswer: { stop: [{ pid: 7, startedAt: "1" }] },
  });
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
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
      onOpen={vi.fn()}
      onStop={vi.fn()}
    />,
  );
  const keep = screen.getByRole("button", { name: "Keep this one" });
  await expect.element(keep).toBeVisible();
  await keep.click();
  expect(onAction).toHaveBeenCalledWith({ type: "keep", workerId: "b", discard: false });
});

it("shows unique comparisons and offers changes only for racers with changes", async () => {
  const workers = [
    {
      ...group.workers[0]!,
      effort: { id: "reasoningEffort", value: "low", label: "Low" },
      endedAt: "2026-01-01T00:00:02.000Z",
    },
    group.workers[1]!,
    group.workers[2]!,
  ];
  await using screen = await render(
    <RaceCard
      group={{
        ...group,
        workers,
        race: {
          ...group.race!,
          results: {
            ...group.race!.results,
            a: { ...group.race!.results.a!, callers: 0 },
            c: { checks: "none", failedChecks: [], callers: 0, files: 0, lines: 0 },
          },
        },
      }}
      canKeep
      busy={false}
      onAction={vi.fn()}
      onSeeChanges={vi.fn()}
      onOpen={vi.fn()}
      onStop={vi.fn()}
    />,
  );
  const first = screen.getByRole("listitem").first();
  await expect.element(first.getByText("Sol · Low")).toBeVisible();
  await expect.element(first.getByText("Fastest")).toBeVisible();
  await expect.element(first.getByText("Smallest change")).toBeVisible();
  await expect.element(screen.getByText("0 callers missed")).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("listitem").nth(2).getByRole("button", { name: "See changes" }))
    .not.toBeInTheDocument();
});

it("keeps a working racer's activity on the same line and cuts it at the end", async () => {
  const activity = "npm test " + "very-long-test-file ".repeat(80);
  await using screen = await render(
    <div style={{ width: 300 }}>
      <RaceCard
        group={{
          ...group,
          workers: [
            { ...group.workers[0]!, state: "working", endedAt: null, lastLine: activity },
            ...group.workers.slice(1),
          ],
          counts: { ...group.counts, working: 1, done: 1 },
          race: { ...group.race!, results: {} },
        }}
        canKeep
        busy={false}
        onAction={vi.fn()}
        onSeeChanges={vi.fn()}
        onOpen={vi.fn()}
        onStop={vi.fn()}
      />
    </div>,
  );
  const row = screen.getByRole("listitem").first();
  const model = row.getByText("Sol", { exact: true }).element();
  const line = row.getByText(activity.trim(), { exact: true }).element();
  expect(line.getBoundingClientRect().top).toBe(model.getBoundingClientRect().top);
  expect(line.scrollWidth).toBeGreaterThan(line.clientWidth);
  expect(getComputedStyle(line).textOverflow).toBe("ellipsis");
});

it("stops a running race with its one button", async () => {
  const onStop = vi.fn();
  await using screen = await render(
    <RaceCard
      group={{ ...group, counts: { ...group.counts, working: 1, done: 1 } }}
      canKeep
      busy={false}
      onAction={vi.fn()}
      onSeeChanges={vi.fn()}
      onOpen={vi.fn()}
      onStop={onStop}
    />,
  );
  await screen.getByRole("button", { name: "Stop" }).click();
  expect(onStop).toHaveBeenCalledOnce();
});
