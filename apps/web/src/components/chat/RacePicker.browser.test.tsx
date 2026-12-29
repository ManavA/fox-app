import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { expect, it, vi } from "vite-plus/test";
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
      unavailable={[]}
      onClose={() => undefined}
      onChoose={() => undefined}
      onOpenProvider={() => undefined}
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

it("puts chosen models first and keeps each racer's selected effort", async () => {
  await page.viewport(960, 900);
  const instanceId = ProviderInstanceId.make("codex");
  const options = [
    ...Array.from({ length: 12 }, (_, index) => ({
      instanceId,
      model: `model-${index}`,
      name: `Model ${index}`,
      preferred: false,
    })),
    {
      instanceId,
      model: "sol",
      name: "Sol",
      preferred: true,
      effort: {
        id: "reasoningEffort",
        defaultValue: "low",
        choices: [
          { value: "low", label: "Low" },
          { value: "high", label: "High" },
        ],
      },
    },
    { instanceId, model: "account", name: "Flash", route: "Account", preferred: false },
    { instanceId, model: "api", name: "Flash", route: "API key", preferred: false },
  ];
  const onChoose = vi.fn();
  await using _screen = await render(
    <RacePicker
      options={options}
      initial={[options[12]!, options[13]!]}
      unavailable={[]}
      onClose={() => {}}
      onChoose={onChoose}
      onOpenProvider={() => undefined}
    />,
  );
  const dialog = page.getByRole("dialog", { name: "Race this task" });
  await expect.element(dialog.getByRole("checkbox").first()).toHaveAccessibleName("Sol");
  const listHeight = dialog
    .getByRole("checkbox")
    .last()
    .element()
    .closest(".overflow-y-auto")
    ?.getBoundingClientRect().height;
  expect(listHeight).toBeGreaterThan(320);
  await expect.element(dialog.getByRole("checkbox", { name: /Flash.*Account/ })).toBeChecked();
  await expect.element(dialog.getByRole("checkbox", { name: /Flash.*API key/ })).toBeVisible();
  const effort = dialog.getByRole("combobox", { name: "Effort for Sol" });
  await expect.element(effort).toHaveValue("low");
  await effort.selectOptions("high");
  await dialog.getByRole("button", { name: "Done" }).click();
  expect(onChoose).toHaveBeenCalledWith([
    { instanceId, model: "sol", effort: { id: "reasoningEffort", value: "high", label: "High" } },
    { instanceId, model: "account" },
  ]);
});
