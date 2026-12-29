import { RegistryProvider } from "@effect/atom-react";
import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";

it("offers updates, automatic updates and beta versions, and the usage data guide", async () => {
  // The modules read this once, as in the desktop app.
  const updateState: DesktopUpdateState = {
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

  await expect.element(screen.getByRole("switch", { name: "Automatic updates" })).toBeChecked();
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
