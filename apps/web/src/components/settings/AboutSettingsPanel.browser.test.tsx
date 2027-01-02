import { RegistryProvider } from "@effect/atom-react";
import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";

const upToDate: DesktopUpdateState = {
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

function stubUpdateBridge(state: DesktopUpdateState, overrides: Record<string, unknown> = {}) {
  const known: Record<string, unknown> = {
    getLocalEnvironmentBootstraps: () => [],
    getSystemLocale: () => "en",
    getUpdateState: async () => state,
    ...overrides,
  };
  vi.stubGlobal(
    "desktopBridge",
    new Proxy(known, {
      get: (_, name) =>
        known[String(name)] ??
        (String(name).startsWith("on") ? () => () => undefined : () => Promise.resolve(null)),
    }),
  );
  vi.resetModules();
}

it("offers updates, automatic updates and beta versions, and the usage data guide", async () => {
  stubUpdateBridge(upToDate);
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

it("says when an update becomes mandatory and then offers no postponing", async () => {
  const offered: DesktopUpdateState = {
    ...upToDate,
    status: "downloaded",
    availableVersion: "2.0.1",
    downloadedVersion: "2.0.1",
  };
  for (const mandatory of [false, true]) {
    stubUpdateBridge({ ...offered, schedule: mandatory ? { mandatory } : {} });
    const { AboutSettingsPanel } = await import("./SettingsPanels");
    await using screen = await render(
      <RegistryProvider>
        <AboutSettingsPanel />
      </RegistryProvider>,
    );
    await expect
      .element(
        screen.getByText(
          "You choose the time during the first day. After that, Fox installs the update by itself.",
        ),
      )
      .toBeVisible();
    await expect
      .poll(() => screen.getByRole("button", { name: "Tonight" }).query() !== null)
      .toBe(!mandatory);
  }
});

it("names a new version on Linux and links its release, without an install", async () => {
  const openExternal = vi.fn(async () => true);
  stubUpdateBridge(
    {
      ...upToDate,
      enabled: false,
      status: "manual",
      availableVersion: "2.0.1",
    },
    { openExternal },
  );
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

it("names the downloaded version and its scheduled installation", async () => {
  const now = new Date(2026, 11, 30, 22, 55);
  const countdownUntil = new Date(2026, 11, 30, 23).getTime();
  vi.setSystemTime(now);
  try {
    stubUpdateBridge({
      ...upToDate,
      status: "downloaded",
      availableVersion: "2.0.0-beta.7",
      downloadedVersion: "2.0.0-beta.7",
      schedule: { countdownUntil },
    });
    const { AboutSettingsPanel } = await import("./SettingsPanels");
    await using screen = await render(
      <RegistryProvider>
        <AboutSettingsPanel />
      </RegistryProvider>,
    );

    await expect.element(screen.getByText("Fox 2.0.0-beta.7 is ready")).toBeVisible();
    await expect.element(screen.getByText("Installs tonight at 23:00")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Install" })).toBeEnabled();
  } finally {
    vi.useRealTimers();
  }
});

it("names when a postponement ends before an installation is scheduled", async () => {
  vi.setSystemTime(new Date(2026, 11, 30, 20));
  try {
    stubUpdateBridge({
      ...upToDate,
      status: "downloaded",
      availableVersion: "2.0.0-beta.7",
      downloadedVersion: "2.0.0-beta.7",
      schedule: { postponeUntil: new Date(2026, 11, 30, 22).getTime() },
    });
    const { AboutSettingsPanel } = await import("./SettingsPanels");
    await using screen = await render(
      <RegistryProvider>
        <AboutSettingsPanel />
      </RegistryProvider>,
    );
    await expect.element(screen.getByText("Postponed until 22:00")).toBeVisible();
  } finally {
    vi.useRealTimers();
  }
});
