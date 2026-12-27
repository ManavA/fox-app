import { RegistryProvider } from "@effect/atom-react";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";

it("offers no app update and says whose privacy policy it links to", async () => {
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
  await expect.element(screen.getByText(/only if you turn it on/)).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Check for Updates" }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByText("Update track")).not.toBeInTheDocument();
  expect(searchSettings("update track").map(({ id }) => id)).not.toContain("update-track");
});
