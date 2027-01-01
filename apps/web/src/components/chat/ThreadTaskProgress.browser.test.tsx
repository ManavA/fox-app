import { NodeId, PlanId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { type TaskListPlan } from "../../session-logic";
import { ThreadTaskProgress } from "./ThreadDetailsTasks";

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
      <ThreadTaskProgress
        progress={{
          plan,
          current: plan.steps[1]!,
          position: 2,
          total: 3,
          next: plan.steps[2]!,
        }}
      />
      <textarea aria-label="Message" className="min-h-20 rounded-lg border border-border p-3" />
    </div>
  );
  await using screen = await render(app);
  const disclosure = screen.getByRole("button", { name: /Sketch the new layout.*2 of 3/ });

  await expect.element(disclosure).toBeVisible();
  await expect.element(screen.getByText("Check the layout on a small screen")).toBeVisible();
  await expect
    .element(screen.getByText("Read the notes", { exact: false }))
    .not.toBeInTheDocument();
  await disclosure.click();
  await expect.element(screen.getByRole("list")).toBeVisible();
  await expect.element(screen.getByText("Read the notes", { exact: false })).toBeVisible();
  await expect.element(screen.getByText("42s")).toBeVisible();

  if (pictures) {
    for (const [theme, width] of [
      ["light", 900],
      ["dark", 900],
      ["light", 390],
      ["dark", 390],
    ] as const) {
      document.documentElement.classList.toggle("dark", theme === "dark");
      document.documentElement.classList.toggle("light", theme === "light");
      await page.viewport(width, 430);
      await page.screenshot({
        path: `${pictures}/${theme}-${width}-open.png`,
        scale: "css",
      } as never);
      await disclosure.click();
      await page.screenshot({ path: `${pictures}/${theme}-${width}.png`, scale: "css" } as never);
      await disclosure.click();
    }
    document.documentElement.classList.remove("dark", "light");
  }
});
