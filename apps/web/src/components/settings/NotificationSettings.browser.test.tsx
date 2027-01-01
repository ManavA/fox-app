import { confirmDialogsFor } from "../../confirmDialog";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render, stubGlobal } from "../../../test/render";
import {
  __resetClientSettingsPersistenceForTests,
  __setClientSettingsForTests,
  getClientSettings,
} from "../../hooks/useSettings";
import { NotificationSettings } from "./NotificationSettings";
import { useMacPermissions } from "../onboarding/useMacPermissions";
import { useSettingsRestore } from "./SettingsPanels";
import { SettingsScopeProvider } from "./SettingsScopeContext";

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

it("enables Needs you when macOS grants notification permission", async () => {
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, needsYouAlert: "off" });
  onTestFinished(__resetClientSettingsPersistenceForTests);
  const update = vi.fn(async () => {});
  let granted = false;
  const readMacPermissions = vi.fn(async () => ({
    permissions: [{ id: "notifications", granted, optional: false }],
  }));
  using _bridge = stubGlobal("desktopBridge", {
    getLocalEnvironmentBootstraps: async () => [],
    getClientPlatform: () => "darwin",
    readMacPermissions,
    setClientSettings: update,
  });
  function PermissionCard() {
    const status = useMacPermissions();
    return <span>{String(status?.permissions[0]?.granted)}</span>;
  }
  await using screen = await render(<PermissionCard />);
  await expect.element(screen.getByText("false")).toBeVisible();
  granted = true;
  window.dispatchEvent(new Event("focus"));
  await expect.element(screen.getByText("true")).toBeVisible();
  expect(getClientSettings()).toMatchObject({ needsYouAlert: "quiet" });
});

it("lists and restores Done when it is the only alert changed", async () => {
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, doneAlert: "off" });
  onTestFinished(__resetClientSettingsPersistenceForTests);
  using _bridge = stubGlobal("desktopBridge", {
    getLocalEnvironmentBootstraps: async () => [],
    getClientPlatform: () => "darwin",
    setClientSettings: vi.fn(async () => {}),
  });
  function Restore() {
    const { changedSettingLabels, restoreDefaults } = useSettingsRestore();
    return (
      <button onClick={() => void restoreDefaults()}>{changedSettingLabels.join(", ")}</button>
    );
  }
  await using screen = await render(
    <SettingsScopeProvider search={{}} onChange={() => {}}>
      <Restore />
    </SettingsScopeProvider>,
  );
  const restore = screen.getByRole("button", { name: /\bNew result\b/ });
  await expect.element(restore).toBeVisible();
  const dialog = confirmDialogsFor(window);
  using _dialog = { [Symbol.dispose]: dialog.subscribe(() => {}) };
  await restore.click();
  const confirmation = dialog.read();
  expect(confirmation).toMatchObject({
    status: "confirming",
    message: expect.stringContaining("New result"),
  });
  dialog.respond(confirmation, true);
  await vi.waitFor(() => expect(getClientSettings().doneAlert).toBe("quiet"));
});
