import { NodeId, PlanId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";
import { type TaskListPlan } from "../../session-logic";
import { ChatProgress } from "./ChatProgress";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ENVIRONMENT_ID } from "../../../test/fakeEnvironment";
import { useState } from "react";
import { previewThemePalette } from "../../themePalette";
import { updateClientSettings } from "../../hooks/useSettings";

function TaskDisclosure({ plan }: { readonly plan: TaskListPlan }) {
  const [open, setOpen] = useState(false);
  return (
    <ChatProgress
      thread={scopeThreadRef(ENVIRONMENT_ID, plan.threadId)}
      task={{ plan, current: plan.steps[1]!, position: 2, total: 3, next: plan.steps[2]! }}
      queued={0}
      queue={null}
      workers={undefined}
      renderWorkers={() => null}
      workflow={null}
      open={open}
      onOpenChange={setOpen}
    />
  );
}

it("shows the current and next task, and opens the list with time used", async () => {
  const plan: TaskListPlan = {
    id: PlanId.make("task-plan"),
    threadId: ThreadId.make("task-chat"),
    runId: RunId.make("task-run"),
    nodeId: NodeId.make("task-node"),
    kind: "todo_list",
    status: "active",
    steps: [
      { id: "read", text: "Read the notes", status: "completed", durationMs: 42000 },
      { id: "sketch", text: "Sketch the new layout", status: "running" },
      { id: "check", text: "Check the layout on a small screen", status: "pending" },
    ],
  };
  const pictures = import.meta.env.VITE_PROGRESS_PICTURES;
  const size = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(size.width, size.height),
  };
  const app = (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-2 bg-background p-3 text-foreground">
      <TaskDisclosure plan={plan} />
      <textarea aria-label="Message" className="min-h-20 rounded-lg border border-border p-3" />
    </div>
  );
  await using screen = await render(app);
  const disclosure = screen.getByRole("button", { name: /Sketch the new layout.*2 of 3/ });

  await expect.element(disclosure).toBeVisible();
  await expect
    .element(screen.getByText("Check the layout on a small screen", { exact: false }))
    .toBeVisible();
  await expect.element(page.getByText("Read the notes", { exact: false })).not.toBeInTheDocument();
  await disclosure.click();
  await expect.element(page.getByRole("list")).toBeVisible();
  await expect.element(page.getByText("Read the notes", { exact: false })).toBeVisible();
  await expect.element(page.getByText("42s")).toBeVisible();

  if (pictures) {
    for (const [theme, width] of [
      ["light", 900],
      ["dark", 900],
      ["light", 390],
      ["dark", 390],
    ] as const) {
      previewThemePalette("fox-default", theme);
      await page.viewport(width, 430);
      await page.screenshot({
        path: `${pictures}/${theme}-${width}-open.png`,
        scale: "css",
      } as never);
      await disclosure.click();
      await page.screenshot({ path: `${pictures}/${theme}-${width}.png`, scale: "css" } as never);
      await disclosure.click();
    }
    previewThemePalette("fox-default", "light");
  }

  try {
    await act(() => updateClientSettings({ broadcastMode: true }));
    await expect.element(page.getByRole("button", { name: /Tasks.*2 of 3/ })).toBeVisible();
    expect(document.body.textContent).not.toMatch(
      /Sketch the new layout|Check the layout|Read the notes/,
    );
  } finally {
    await act(() => updateClientSettings({ broadcastMode: false }));
  }
});
