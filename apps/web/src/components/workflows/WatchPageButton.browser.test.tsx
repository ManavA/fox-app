import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/index.css";

import { render } from "../../../test/render";
import { WatchPageDialog } from "./WatchPageButton";

it("collects the page and condition before enabling Workflows", async () => {
  const onOpenDraft = vi.fn();
  const turnOn = vi.fn<(next: () => void) => void>();
  await using screen = await render(
    <WatchPageDialog on={false} turningOn={false} turnOn={turnOn} onOpenDraft={onOpenDraft} />,
  );
  await screen.getByRole("button", { name: "Watch a page" }).click();
  expect(turnOn).not.toHaveBeenCalled();
  const dialog = page.getByRole("dialog", { name: "Watch a page" });
  const enable = dialog.getByRole("button", { name: "Turn on Workflows and open draft" });
  await expect.element(enable).toBeDisabled();
  await dialog.getByRole("textbox", { name: "Page URL" }).fill("https://example.com/");
  await expect.element(enable).toBeDisabled();
  await dialog.getByRole("textbox", { name: "Condition" }).fill("The item is back in stock");
  expect(onOpenDraft).not.toHaveBeenCalled();
  await enable.click();
  expect(turnOn).toHaveBeenCalledOnce();
  expect(onOpenDraft).not.toHaveBeenCalled();
  turnOn.mock.calls[0]![0]();
  expect(onOpenDraft).toHaveBeenCalledWith(expect.stringContaining("The item is back in stock"));
  expect(onOpenDraft.mock.calls[0]?.[0]).toContain("https://example.com/");
});
