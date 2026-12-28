import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { FoxMapChanges } from "./FoxMapChanges";
import type { FoxMapModel } from "./FoxMapView";

it.each([0, 1])("shows %s live agents instead of stale registrations", async (running) => {
  const checkouts = [
    {
      name: "main",
      branch: "main",
      worktree: ".",
      current: true,
      changedFiles: 1,
      agents: [{ id: "old", harness: "codex", role: null, status: "running", seen: "2026-12-01" }],
      modules: [],
    },
  ] as unknown as Parameters<typeof FoxMapChanges>[0]["checkouts"];
  const model = {
    looks: new Map([["main", { name: "main", current: true, slot: 0, thread: null }]]),
    running: new Map([["main", running]]),
    select: vi.fn(),
    openThread: vi.fn(),
  } as unknown as FoxMapModel;
  await using screen = await render(
    <FoxMapChanges checkouts={checkouts} listed={new Set()} model={model} />,
  );
  const count = screen.getByText("1 agent running");
  if (running === 0) await expect.element(count).not.toBeInTheDocument();
  else await expect.element(count).toBeVisible();
});
