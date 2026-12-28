import { RegistryProvider } from "@effect/atom-react";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";

it("shows manual Fox updates and the usage data guide", async () => {
  // The modules read this once, as in the desktop app.
  const known: Record<string, unknown> = {
    getLocalEnvironmentBootstraps: () => [],
    getSystemLocale: () => "en",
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

  await expect.element(screen.getByText(/Fox does not update itself yet/)).toBeVisible();
  await expect.element(screen.getByText(/Fox has no built-in usage data collector/)).toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "View guide" }))
    .toHaveAttribute("href", "https://github.com/ManavA/fox-app/blob/main/docs/user/telemetry.md");
  await expect
    .element(screen.getByRole("button", { name: "Check for Updates" }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByText("Update track")).not.toBeInTheDocument();
  expect(searchSettings("update track").map(({ id }) => id)).not.toContain("update-track");
});
