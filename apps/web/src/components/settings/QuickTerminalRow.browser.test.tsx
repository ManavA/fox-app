import "../../index.css";
import type { DesktopBridge, DesktopQuickTerminalState } from "@t3tools/contracts/ipc";
import { DEFAULT_CLIENT_SETTINGS, type SnapShotKeyChord } from "@t3tools/contracts/settings";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import {
  __resetClientSettingsPersistenceForTests,
  __setClientSettingsForTests,
  getClientSettings,
} from "../../hooks/useSettings";
import { QuickTerminalRow } from "./QuickTerminalRow";

const TAKEN = "This shortcut is already used by the system or another app.";

/** A desktop app on a system where another app holds Ctrl+Alt+Y. */
function stubDesktop(supported = true) {
  let state: DesktopQuickTerminalState = { supported, registered: false, message: null };
  const previous = window.desktopBridge;
  window.desktopBridge = {
    getQuickTerminalState: async () => state,
    setQuickTerminalShortcut: async (shortcut: SnapShotKeyChord | null) =>
      (state =
        shortcut?.key === "y"
          ? { ...state, message: TAKEN }
          : { supported, registered: shortcut !== null, message: null }),
    setSnapShotShortcutSuppressed: async () => {},
    getClientSettings: async () => null,
    setClientSettings: async () => {},
  } as unknown as DesktopBridge;
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  return {
    [Symbol.dispose]: () => {
      if (previous) window.desktopBridge = previous;
      else delete window.desktopBridge;
      __resetClientSettingsPersistenceForTests();
    },
  };
}

it("sets a shortcut, keeps it when a new one is taken, and turns off", async () => {
  using _desktop = stubDesktop();
  await using _screen = await render(<QuickTerminalRow />);
  await page.getByRole("button", { name: "Set a shortcut for Quick terminal" }).click();
  await expect.element(page.getByText("Press your shortcut. Esc cancels.")).toBeVisible();
  await userEvent.keyboard("{Control>}{Alt>}t{/Alt}{/Control}");
  await vi.waitFor(() =>
    expect(getClientSettings().quickTerminalShortcut).toMatchObject({ key: "t", altKey: true }),
  );

  await page.getByRole("button", { name: /^Change the shortcut for Quick terminal/ }).click();
  await userEvent.keyboard("{Control>}{Alt>}y{/Alt}{/Control}");
  await expect.element(page.getByText(TAKEN)).toBeVisible();
  expect(getClientSettings().quickTerminalShortcut?.key).toBe("t");

  await page.getByRole("button", { name: "Turn off the quick terminal" }).click();
  await vi.waitFor(() => expect(getClientSettings().quickTerminalShortcut).toBeNull());
});

it("says why it is missing on Wayland", async () => {
  using _desktop = stubDesktop(false);
  await using _screen = await render(<QuickTerminalRow />);
  await expect.element(page.getByText(/^Not available on Wayland/)).toBeVisible();
  expect(
    page.getByRole("button", { name: "Set a shortcut for Quick terminal" }).elements(),
  ).toEqual([]);
});
