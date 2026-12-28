import {
  type CheckModelVendorInput,
  type CheckModelVendorResult,
  ModelVendorError,
  type ModelVendorModel,
  type SaveModelVendorInput,
} from "@t3tools/contracts/modelVendor";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type { ComponentProps } from "react";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { ModelVendorSteps } from "./ModelVendorDialog";

const model = (slug: string): ModelVendorModel => ({
  slug,
  name: `Name of ${slug}`,
  contextWindowTokens: 262_144,
  inputPrice: 0.3,
  outputPrice: 1.2,
});

function setup(
  answers: ReadonlyArray<CheckModelVendorResult>,
  props: Partial<ComponentProps<typeof ModelVendorSteps>> = {},
) {
  const checks: CheckModelVendorInput[] = [];
  const saves: SaveModelVendorInput[] = [];
  const events: string[] = [];
  const element = (
    <ModelVendorSteps
      environmentLabel="Laptop"
      vendor="openrouter"
      canManage
      prepared={null}
      claudeInstalled
      check={async (input) => {
        checks.push(input);
        return AsyncResult.success(answers[checks.length - 1] ?? answers.at(-1)!);
      }}
      save={async (input) => {
        saves.push(input);
        return AsyncResult.success({ instanceId: ProviderInstanceId.make("saved") });
      }}
      onSaved={(id) => events.push(id)}
      onClose={() => events.push("closed")}
      {...props}
    />
  );
  return { checks, saves, events, element };
}

it("adds OpenRouter from a pasted key and a searched model", async () => {
  const models = Array.from({ length: 60 }, (_, index) => model(`maker/model-${index}`));
  const { checks, saves, events, element } = setup([
    { status: "wrongKey", models: [] },
    { status: "noCredit", models },
  ]);
  await using _screen = await render(element);
  const next = page.getByRole("button", { name: "Next" });
  await next.click();
  await expect.element(page.getByText("Enter your OpenRouter key.")).toBeVisible();
  expect(checks).toEqual([]);

  await userEvent.fill(page.getByLabelText("OpenRouter API key"), " made-up-key ");
  await next.click();
  await expect.element(page.getByText(/didn't accept this key/)).toBeVisible();
  expect(checks).toEqual([{ vendor: "openrouter", key: "made-up-key" }]);

  await next.click();
  await expect.element(page.getByText(/this OpenRouter account has no credit/)).toBeVisible();
  const add = page.getByRole("button", { name: "Add OpenRouter" });
  await expect.element(add).toBeDisabled();
  expect(page.getByRole("checkbox").elements()).toHaveLength(50);
  await userEvent.fill(page.getByRole("searchbox"), "model-59");
  await expect.element(page.getByText(/262K context · \$0\.30 in, \$1\.20 out/)).toBeVisible();
  await page.getByRole("checkbox").click();
  await expect
    .element(page.getByText(/New chats start with Name of maker\/model-59/))
    .toBeVisible();
  await add.click();
  await expect.poll(() => events).toEqual(["saved", "closed"]);
  expect(saves).toEqual([{ vendor: "openrouter", key: "made-up-key", models: ["maker/model-59"] }]);
});

it("changes an added provider's models with its saved key", async () => {
  const instanceId = ProviderInstanceId.make("deepseek");
  const { checks, saves, events, element } = setup(
    [{ status: "ok", models: [model("deepseek-flash"), model("deepseek-v4-pro")] }],
    { vendor: "deepseek", instanceId, savedModels: ["deepseek-v4-pro"] },
  );
  await using _screen = await render(element);
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByRole("checkbox", { name: /deepseek-flash/ }).click();
  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => events).toEqual(["saved", "closed"]);
  expect(checks).toEqual([{ vendor: "deepseek", instanceId }]);
  expect(saves).toEqual([
    { vendor: "deepseek", instanceId, models: ["deepseek-v4-pro", "deepseek-flash"] },
  ]);
});

it("keeps the dialog open and says why a save failed", async () => {
  const { events, element } = setup([{ status: "ok", models: [model("deepseek-flash")] }], {
    vendor: "deepseek",
    save: async () =>
      AsyncResult.failure(
        Cause.fail(new ModelVendorError({ reason: "notSaved", detail: "not shown" })),
      ),
  });
  await using _screen = await render(element);
  await userEvent.fill(page.getByLabelText("DeepSeek API key"), "made-up-key");
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByRole("button", { name: "Add DeepSeek" }).click();
  await expect.element(page.getByText("Couldn't save DeepSeek. Try again.")).toBeVisible();
  expect(events).toEqual([]);
});

it("defaults to Go and switches the models and prices with the billing plan", async () => {
  const flash = { ...model("deepseek-v4.1-flash"), name: "DeepSeek V4.1 Flash" };
  const { saves, events, element } = setup(
    [
      {
        status: "ok",
        models: [flash],
        plan: "go",
        plans: [
          { plan: "go", models: [flash, model("go-only")] },
          { plan: "credits", models: [flash, model("credits-only")] },
        ],
      },
    ],
    { vendor: "opencode" },
  );
  await using _screen = await render(element);
  await userEvent.fill(page.getByLabelText("OpenCode API key"), "made-up-key");
  await page.getByRole("button", { name: "Next" }).click();
  await expect.element(page.getByRole("radio", { name: "Go subscription" })).toBeChecked();
  await expect.element(page.getByRole("checkbox", { name: /DeepSeek V4.1 Flash/ })).toBeChecked();
  await expect.element(page.getByText(/Included in Go/).first()).toBeVisible();
  await page.getByRole("radio", { name: "Pay as you go" }).click();
  await expect.element(page.getByRole("checkbox", { name: /go-only/ })).not.toBeInTheDocument();
  await expect.element(page.getByText(/\$0\.30 in, \$1\.20 out/).first()).toBeVisible();
  await page.getByRole("button", { name: "Add OpenCode models" }).click();
  await expect.poll(() => events).toEqual(["saved", "closed"]);
  expect(saves).toEqual([
    {
      vendor: "opencode",
      plan: "credits",
      key: "made-up-key",
      models: ["deepseek-v4.1-flash", "credits-only"],
    },
  ]);
});

it("requires a fresh check after a replacement OpenCode key is refused", async () => {
  const models = [model("deepseek-v4.1-flash")];
  const { element, saves } = setup(
    [
      { status: "ok", models, plan: "go", plans: [{ plan: "go", models }] },
      { status: "wrongKey", models: [] },
    ],
    { vendor: "opencode" },
  );
  await using _screen = await render(element);
  const key = page.getByLabelText("OpenCode API key");
  const next = page.getByRole("button", { name: "Next" });
  await userEvent.fill(key, "first-test-key");
  await next.click();
  await page.getByRole("button", { name: "Back" }).click();
  await userEvent.fill(key, "refused-test-key");
  await next.click();
  await expect.element(page.getByText(/didn't accept this key/)).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Models, step 2" })).toBeDisabled();
  expect(saves).toEqual([]);
});

it("requires a choice before a replacement key switches a saved Go plan to credits", async () => {
  const models = [model("credits-model")];
  const props = {
    vendor: "opencode",
    instanceId: ProviderInstanceId.make("opencode-models"),
    savedPlan: "go",
  } as const;
  const { element, saves } = setup(
    [{ status: "ok", models, plan: "credits", plans: [{ plan: "credits", models }] }],
    props,
  );
  await using _screen = await render(element);
  await userEvent.fill(page.getByLabelText("OpenCode API key"), "replacement-key");
  await page.getByRole("button", { name: "Next" }).click();
  const save = page.getByRole("button", { name: "Save" });
  await expect.element(save).toBeDisabled();
  expect(saves).toEqual([]);
  const credits = page.getByRole("radio", { name: "Pay as you go" });
  await expect.element(credits).not.toBeChecked();
  await credits.click();
  await save.click();
  expect(saves).toEqual([
    {
      vendor: "opencode",
      instanceId: props.instanceId,
      key: "replacement-key",
      plan: "credits",
      confirmPlanChange: true,
      models: ["credits-model"],
    },
  ]);
});
