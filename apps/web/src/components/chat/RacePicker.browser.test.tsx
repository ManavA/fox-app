import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/index.css";
import { render } from "../../../test/render";
import { RacePicker } from "./RacePicker";

it("insets the title, options and actions from the edges of the race dialog", async () => {
  await page.viewport(960, 720);
  await using _screen = await render(
    <RacePicker
      options={[
        {
          instanceId: ProviderInstanceId.make("codex"),
          model: "test-model",
          name: "Codex",
          preferred: true,
        },
      ]}
      initial={[]}
      onClose={() => undefined}
      onChoose={() => undefined}
    />,
  );
  const dialog = page.getByRole("dialog", { name: "Race this task" });
  await expect.element(dialog).toBeVisible();
  const bounds = dialog.element().getBoundingClientRect();
  const title = dialog.getByRole("heading").element().getBoundingClientRect();
  const option = dialog.getByRole("checkbox", { name: "Codex" }).element().getBoundingClientRect();
  const done = dialog.getByRole("button", { name: "Done" }).element().getBoundingClientRect();

  expect(title.top - bounds.top).toBeGreaterThanOrEqual(16);
  expect(title.left - bounds.left).toBeGreaterThanOrEqual(16);
  expect(option.left - bounds.left).toBeGreaterThanOrEqual(16);
  expect(bounds.right - done.right).toBeGreaterThanOrEqual(16);
  expect(bounds.bottom - done.bottom).toBeGreaterThanOrEqual(12);
});
