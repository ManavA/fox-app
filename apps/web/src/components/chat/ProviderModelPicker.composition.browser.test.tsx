import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { useState } from "react";
import { createPortal } from "react-dom";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { OwnerWindowContext } from "../../lib/ownerWindow";
import { act, render } from "../../../test/render";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { PortalContainerContext } from "../ui/portal-container";
import { ProviderModelPicker, RECENT_MODELS_STORAGE_KEY } from "./ProviderModelPicker";

const instanceId = ProviderInstanceId.make("codex");

function Picker({
  keybindings = [],
  onOpenProviderSetup,
  composer = false,
}: {
  composer?: boolean;
  keybindings?: ResolvedKeybindingsConfig;
  onOpenProviderSetup?: (instanceId: ProviderInstanceId) => void;
}) {
  const [model, setModel] = useState("original");
  return (
    <>
      <output aria-label="Selected model">{model}</output>
      <ProviderModelPicker
        environmentId={null}
        activeInstanceId={instanceId}
        model={model}
        lockedProvider={null}
        instanceEntries={deriveProviderInstanceEntries([
          {
            instanceId,
            driver: ProviderDriverKind.make("codex"),
            enabled: true,
            installed: true,
            version: null,
            status: "ready",
            auth: { status: "authenticated" },
            checkedAt: "2026-01-01T00:00:00.000Z",
            models: [],
            slashCommands: [],
            skills: [],
          },
          {
            instanceId: ProviderInstanceId.make("antigravity"),
            driver: ProviderDriverKind.make("antigravity"),
            displayName: "Antigravity",
            enabled: false,
            installed: false,
            version: null,
            status: "disabled",
            auth: { status: "unknown" },
            checkedAt: "2026-01-01T00:00:00.000Z",
            models: [],
            slashCommands: [],
            skills: [],
          },
        ])}
        {...(onOpenProviderSetup ? { onOpenProviderSetup } : {})}
        keybindings={keybindings}
        modelOptionsByInstance={
          new Map([
            [
              instanceId,
              [
                { slug: "original", name: "Original model" },
                { slug: "target", name: "Target model" },
              ],
            ],
          ])
        }
        {...(composer ? { isComposerOwned: true, effortColumn: <div>Model settings</div> } : {})}
        settingLabel="Fallback model"
        onInstanceModelChange={(_, selected) => setModel(selected)}
      />
    </>
  );
}

it("offers to set up a provider that is off when a search names it or its models", async () => {
  const onOpenProviderSetup = vi.fn();
  await using _screen = await render(<Picker onOpenProviderSetup={onOpenProviderSetup} />);
  await page.getByRole("button", { name: "Fallback model: Original model" }).click();
  const setUp = page.getByRole("button", { name: "Set up Antigravity" });
  await page.getByPlaceholder("Search models...").fill("Target");
  await expect.element(setUp).not.toBeInTheDocument();
  await page.getByPlaceholder("Search models...").fill("gemini");
  await setUp.click();
  expect(onOpenProviderSetup).toHaveBeenCalledWith("antigravity");
});

it("keeps composition keys out of model selection and dismissal", async () => {
  await using screen = await render(<Picker />);
  await page.getByRole("button", { name: "Fallback model: Original model" }).click();
  const search = page.getByPlaceholder("Search models...");
  await search.fill("Target");
  await expect.element(page.getByRole("option", { name: /Target model/ })).toBeVisible();

  for (const nativeEvent of [{ isComposing: true }, { keyCode: 229 }]) {
    for (const key of ["Enter", "Escape"]) {
      const event = new KeyboardEvent("keydown", {
        key,
        ...nativeEvent,
        bubbles: true,
        cancelable: true,
      });
      await act(() => search.element().dispatchEvent(event));
      expect(event.defaultPrevented).toBe(false);
      await expect.element(search).toBeVisible();
      await expect
        .element(screen.getByRole("status", { name: "Selected model" }))
        .toHaveTextContent("original");
    }
  }

  await userEvent.keyboard("{Enter}");
  await expect.element(search).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("status", { name: "Selected model" }))
    .toHaveTextContent("target");
  await page.getByRole("button", { name: "Fallback model: Target model" }).click();
  await expect.element(search).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(search).not.toBeInTheDocument();
});

it("locks background scroll on the owning pop-out window instead of the main window", async () => {
  const popout = window.open("about:blank", "", "popup,width=640,height=480");
  if (popout === null) throw new Error("expected pop-out window to open");
  using _popout = { [Symbol.dispose]: () => popout.close() };

  await using _screen = await render(
    createPortal(
      <OwnerWindowContext value={popout}>
        <PortalContainerContext value={popout.document.body}>
          <Picker />
        </PortalContainerContext>
      </OwnerWindowContext>,
      popout.document.body,
    ),
  );

  const trigger = popout.document.querySelector<HTMLButtonElement>(
    'button[aria-label="Fallback model: Original model"]',
  );
  if (trigger === null) throw new Error("expected model picker trigger in pop-out");
  await act(() => trigger.click());
  const pickerContent = await vi.waitFor(() => {
    const node = popout.document.querySelector<HTMLElement>("[data-model-picker-content]");
    expect(node).not.toBeNull();
    return node!;
  });

  const PopoutWheelEvent = (popout as typeof window).WheelEvent;
  const wheel = (target: EventTarget, Wheel: typeof WheelEvent = PopoutWheelEvent) => {
    const event = new Wheel("wheel", { bubbles: true, cancelable: true, deltaY: 120 });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };

  expect(wheel(popout.document.body)).toBe(true);
  expect(popout.document.body.style.overflow).toBe("hidden");
  expect(wheel(pickerContent)).toBe(false);
  expect(wheel(document.body, WheelEvent)).toBe(false);
  expect(document.body.style.overflow).not.toBe("hidden");

  await act(() => trigger.click());
  await vi.waitFor(() =>
    expect(popout.document.querySelector("[data-model-picker-content]")).toBeNull(),
  );
  expect(wheel(popout.document.body)).toBe(false);
  expect(popout.document.body.style.overflow).toBe("");
});

it("keeps the composer picker open for tuning and accepts the highlighted model on Return", async () => {
  await using screen = await render(<Picker composer />);
  await page.getByRole("button", { name: "Fallback model: Original model" }).click();
  const search = page.getByPlaceholder("Search models...");
  await search.fill("Target");
  await page.getByRole("option", { name: /Target model/ }).click();
  await expect.element(search).toBeVisible();
  await expect.element(page.getByText("Model settings")).toBeVisible();
  await expect
    .element(screen.getByRole("status", { name: "Selected model" }))
    .toHaveTextContent("target");

  await search.click();
  await userEvent.keyboard("{ArrowDown}{Enter}");
  await expect.element(search).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("button", { name: "Fallback model: Target model" }))
    .toHaveFocus();
});

it("still lists the models used last after a reload", async () => {
  localStorage.removeItem(RECENT_MODELS_STORAGE_KEY);
  await using cleanup = {
    [Symbol.asyncDispose]: async () => localStorage.removeItem(RECENT_MODELS_STORAGE_KEY),
  };
  void cleanup;
  const recent = page.getByText("Recent", { exact: true });
  {
    await using _screen = await render(<Picker composer />);
    await page.getByRole("button", { name: "Fallback model: Original model" }).click();
    await expect.element(recent).not.toBeInTheDocument();
    await page.getByRole("option", { name: /Target model/ }).click();
  }
  await using _reloaded = await render(<Picker composer />);
  await page.getByRole("button", { name: "Fallback model: Original model" }).click();
  await expect.element(recent).toBeVisible();
});

it("keeps a model in its row while the open picker takes both clicks of a double click", async () => {
  localStorage.setItem(
    RECENT_MODELS_STORAGE_KEY,
    JSON.stringify([{ instanceId, model: "original" }]),
  );
  using _cleanup = {
    [Symbol.dispose]: () => localStorage.removeItem(RECENT_MODELS_STORAGE_KEY),
  };
  await using screen = await render(<Picker composer />);
  const trigger = page.getByRole("button", { name: /^Fallback model:/ });
  const names = () =>
    page
      .getByRole("option")
      .elements()
      .map((row) => /Original|Target/.exec(row.textContent)?.[0]);
  await trigger.click();
  await expect.element(page.getByText("Recent", { exact: true })).toBeVisible();
  expect(names()).toEqual(["Original", "Target"]);
  await page.getByRole("option", { name: /Target model/ }).click();
  await expect
    .element(screen.getByRole("status", { name: "Selected model" }))
    .toHaveTextContent("target");
  expect(names()).toEqual(["Original", "Target"]);

  await trigger.click();
  await expect.element(page.getByPlaceholder("Search models...")).not.toBeInTheDocument();
  await trigger.click();
  await expect.element(page.getByPlaceholder("Search models...")).toBeVisible();
  expect(names()).toEqual(["Target", "Original"]);
});
