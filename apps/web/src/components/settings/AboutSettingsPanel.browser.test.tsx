import { RegistryProvider } from "@effect/atom-react";
import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";

// The modules read the bridge once, as in the desktop app.
let updateState: DesktopUpdateState;

it("offers updates, automatic updates and beta versions, and the usage data guide", async () => {
  updateState = {
    enabled: true,
    automatic: true,
    beta: false,
    status: "up-to-date",
    channel: "latest",
    currentVersion: "2.0.0",
    hostArch: "arm64",
    appArch: "arm64",
    runningUnderArm64Translation: false,
    availableVersion: null,
    downloadedVersion: null,
    releaseNotes: [],
    omittedReleaseCount: 0,
    downloadPercent: null,
    checkedAt: null,
    message: null,
    errorContext: null,
    canRetry: false,
  };
  const known: Record<string, unknown> = {
    getLocalEnvironmentBootstraps: () => [],
    getSystemLocale: () => "en",
    getUpdateState: async () => updateState,
  };
  vi.stubGlobal(
    "desktopBridge",
    new Proxy(known, {
      get: (_, name) =>
        known[String(name)] ??
        (String(name).startsWith("on") ? () => () => undefined : () => Promise.resolve(null)),
    }),
  );
  const { AboutSettingsPanel } = await import("./SettingsPanels");
  const { searchSettings } = await import("./settingsSearch");
  await using screen = await render(
    <RegistryProvider>
      <AboutSettingsPanel />
    </RegistryProvider>,
  );

  await expect
    .element(screen.getByRole("combobox", { name: "Install updates automatically" }))
    .toHaveTextContent("When I am away");
  await screen.getByRole("combobox", { name: "Install updates automatically" }).click();
  await expect.element(screen.getByRole("option", { name: "When I quit" })).toBeVisible();
  await expect.element(screen.getByRole("switch", { name: "Beta versions" })).not.toBeChecked();
  await expect.element(screen.getByRole("button", { name: "Up to Date" })).toBeEnabled();
  await expect
    .element(screen.getByText(/Fox sends no usage data unless you set that up/))
    .toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "View guide" }))
    .toHaveAttribute("href", "https://github.com/ManavA/fox-app/blob/main/docs/user/telemetry.md");
  await expect.element(screen.getByText("Update track")).not.toBeInTheDocument();
  expect(searchSettings("update track").map(({ id }) => id)).not.toContain("update-track");
});

it("names a new version on Linux and links its release, without an install", async () => {
  const openExternal = vi.fn(async () => true);
  updateState = {
    ...updateState,
    enabled: false,
    status: "manual",
    availableVersion: "2.0.1",
  };
  vi.stubGlobal("desktopBridge", {
    ...window.desktopBridge,
    getLocalEnvironmentBootstraps: () => [],
    getSystemLocale: () => "en",
    getUpdateState: async () => updateState,
    onUpdateState: (listener: (state: DesktopUpdateState) => void) => {
      listener(updateState);
      return () => undefined;
    },
    openExternal,
  });
  vi.resetModules();
  const { AboutSettingsPanel } = await import("./SettingsPanels");
  await using screen = await render(
    <RegistryProvider>
      <AboutSettingsPanel />
    </RegistryProvider>,
  );
  await expect.element(screen.getByText(/Update 2.0.1 available/)).toBeVisible();
  await expect.element(screen.getByText(/does not install updates on Linux/)).toBeVisible();
  await expect
    .element(screen.getByRole("combobox", { name: "Install updates automatically" }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByText(/in the background/)).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Install" })).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Open release page" }).click();
  expect(openExternal).toHaveBeenCalledWith(
    "https://github.com/ManavA/fox-app/releases/tag/v2.0.1",
  );
});
