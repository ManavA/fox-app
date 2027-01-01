import type { ScheduledTaskCheckResult } from "@t3tools/contracts/scheduledTask";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { ScheduledTaskCheckOptions } from "./ScheduledTaskCheckOptions";

const result = (fields: Partial<ScheduledTaskCheckResult>): ScheduledTaskCheckResult => ({
  outcome: "passed",
  detail: null,
  exitCode: 0,
  output: "",
  outputCut: false,
  ...fields,
});

it("tries the check and shows what the next run would do with its output", async () => {
  const onTry = vi
    .fn<() => Promise<ScheduledTaskCheckResult | null>>()
    .mockResolvedValueOnce(result({ output: "3 failures" }))
    .mockResolvedValueOnce(result({ outcome: "nothing_to_do", exitCode: 1 }))
    .mockResolvedValueOnce(
      result({
        outcome: "failed",
        exitCode: null,
        detail: "Gate script timed out after 60 seconds.",
      }),
    );
  const onWhenChange = vi.fn();
  await using screen = await render(
    <ScheduledTaskCheckOptions when="succeeds" onWhenChange={onWhenChange} onTry={onTry} />,
  );
  const button = screen.getByRole("button", { name: "Try the check now" });
  await button.click();
  await expect.element(screen.getByText("The agent would start")).toBeVisible();
  await expect.element(screen.getByText("3 failures")).toBeVisible();
  await button.click();
  await expect.element(screen.getByText("Nothing to do (exit code 1)")).toBeVisible();
  await button.click();
  await expect.element(screen.getByText("Gate script timed out after 60 seconds.")).toBeVisible();
  await screen.getByRole("combobox").click();
  await screen.getByRole("option", { name: "Only when its output changed" }).click();
  expect(onWhenChange).toHaveBeenCalledWith("changed");
});
