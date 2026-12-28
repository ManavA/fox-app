import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { CheckDshResult, SaveDshInput } from "@t3tools/contracts/dsh";
import { ModelVendorError } from "@t3tools/contracts/modelVendor";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type { ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { DshSteps } from "./DshDialog";

const missing: CheckDshResult = { status: "notInstalled", hasKey: false };
const installed: CheckDshResult = { status: "ok", version: "0.3.0", hasKey: false };
const saved = AsyncResult.success({ instanceId: ProviderInstanceId.make("dsh"), noCredit: false });

function setup(
  answers: ReadonlyArray<CheckDshResult>,
  props: Partial<ComponentProps<typeof DshSteps>> = {},
) {
  const saves: SaveDshInput[] = [];
  const events: string[] = [];
  let checks = 0;
  const element = (
    <DshSteps
      environmentLabel="Laptop"
      canManage
      check={async () => AsyncResult.success(answers[checks++] ?? answers.at(-1)!)}
      save={async (input) => {
        saves.push(input);
        return saved;
      }}
      Terminal={({ session, onCommandFinished }) => (
        <button type="button" onClick={onCommandFinished}>
          Run {session.command}
        </button>
      )}
      installSession={() => ({
        environmentId: EnvironmentId.make("laptop"),
        agent: "dsh",
        cwd: "/",
        command: "npm install -g @deepseek-ai/dsh",
        keybindings: [],
      })}
      onSaved={(id) => events.push(id)}
      onClose={() => events.push("closed")}
      {...props}
    />
  );
  return { saves, events, element };
}
const button = (name: string) => page.getByRole("button", { name, exact: true });
const key = page.getByLabelText("DeepSeek API key");

it("installs dsh in a terminal, then adds it with a key", async () => {
  const { saves, events, element } = setup([missing, installed]);
  await using _screen = await render(element);

  await expect.element(page.getByText("dsh isn't installed on Laptop yet.")).toBeVisible();
  await expect.element(page.getByText("npm install -g @deepseek-ai/dsh")).toBeVisible();
  await button("Install").click();
  await button("Run npm install -g @deepseek-ai/dsh").click();

  await expect.element(page.getByText("dsh 0.3.0 is installed on Laptop.")).toBeVisible();
  await button("Add").click();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("Run dsh web to sign in, or enter a DeepSeek API key.");
  await key.fill(" made-up ");
  await button("Add").click();
  await vi.waitFor(() => expect(events).toEqual(["dsh", "closed"]));
  expect(saves).toEqual([{ key: "made-up" }]);
});

it("keeps the dialog open when DeepSeek refuses the key", async () => {
  const { events, element } = setup([installed], {
    save: async () =>
      AsyncResult.failure(Cause.fail(new ModelVendorError({ reason: "wrongKey", detail: "" }))),
  });
  await using _screen = await render(element);
  await key.fill("made-up");
  await button("Add").click();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent(
      "DeepSeek didn't accept this key. Run dsh web to sign in and choose a DeepSeek account model, or enter a different API key.",
    );
  expect(events).toEqual([]);
});

it("needs no key when dsh already has one", async () => {
  const { saves, events, element } = setup([
    { ...installed, hasKey: true, instanceId: ProviderInstanceId.make("mine") },
  ]);
  await using _screen = await render(element);
  await button("Save").click();
  await vi.waitFor(() => expect(events).toEqual(["dsh", "closed"]));
  expect(saves).toEqual([{}]);
});

it("adds dsh with the account advertised by its ACP model list", async () => {
  const { saves, events, element } = setup([{ ...installed, hasAccount: true }]);
  await using _screen = await render(element);
  await expect
    .element(page.getByText("Signed in with your DeepSeek account. No key is needed."))
    .toBeVisible();
  await button("Add").click();
  await vi.waitFor(() => expect(events).toEqual(["dsh", "closed"]));
  expect(saves).toEqual([{}]);
});

it("says that an old dsh must be updated", async () => {
  const { element } = setup([{ status: "tooOld", version: "0.1.1", hasKey: true }]);
  await using _screen = await render(element);
  await expect
    .element(page.getByRole("status"))
    .toHaveTextContent("dsh 0.1.1 is too old. Fox needs 0.1.2 or newer.");
});
