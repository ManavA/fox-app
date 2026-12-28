import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render, stubGlobal } from "../../../test/render";
import {
  __resetClientSettingsPersistenceForTests,
  __setClientSettingsForTests,
} from "../../hooks/useSettings";
import { NotificationSettings } from "./NotificationSettings";

it("shows registration failure without saving an occupied shortcut", async () => {
  const setAttentionShortcut = vi.fn(async () => ({
    supported: true,
    registered: false,
    message: "Shortcut is in use",
  }));
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  onTestFinished(__resetClientSettingsPersistenceForTests);
  const update = vi.fn(async () => {});
  using _bridge = stubGlobal("desktopBridge", {
    getLocalEnvironmentBootstraps: async () => [],
    getClientPlatform: () => "linux",
    getAttentionShortcutState: async () => ({ supported: true, registered: false, message: null }),
    setAttentionShortcut,
    setClientSettings: update,
    setSnapShotShortcutSuppressed: vi.fn(async () => {}),
  });
  await using screen = await render(<NotificationSettings />);
  const recorder = screen.getByRole("button", { name: "Set a shortcut for Alert panel" });
  await recorder.click();
  await userEvent.keyboard("{Control>}{Shift>}x{/Shift}{/Control}");
  await vi.waitFor(() => expect(setAttentionShortcut).toHaveBeenCalledOnce());
  await expect.element(screen.getByText("Shortcut is in use")).toBeVisible();
  expect(update).not.toHaveBeenCalled();
});
