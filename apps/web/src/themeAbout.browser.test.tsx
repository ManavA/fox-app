import { RegistryProvider } from "@effect/atom-react";
import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
import { getThemeColorsForAppearance } from "@t3tools/shared/themePalettes";
import { APP_THEMES } from "@t3tools/shared/themeCollection";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "@fontsource-variable/inter";
import "~/index.css";
import { layoutIssues } from "../test/layoutIssues";
import { render } from "../test/render";
import { contrastIssues, takePicture } from "../test/themeAudit";

const update: DesktopUpdateState = {
  enabled: true,
  automatic: true,
  beta: false,
  status: "downloaded",
  channel: "latest",
  currentVersion: "2.0.0",
  hostArch: "arm64",
  appArch: "arm64",
  runningUnderArm64Translation: false,
  availableVersion: "2.0.1",
  downloadedVersion: "2.0.1",
  releaseNotes: [],
  omittedReleaseCount: 0,
  downloadPercent: null,
  checkedAt: null,
  message: null,
  errorContext: null,
  canRetry: false,
};
const pictures = import.meta.env.VITE_THEME_PICTURES as string | undefined;

// oxlint-disable-next-line t3code/no-test-timeout-or-unreasoned-skip -- Renders the page in every bundled theme at two widths.
it("every theme keeps About with an update ready readable", async () => {
  const known: Record<string, unknown> = {
    getLocalEnvironmentBootstraps: () => [],
    getSystemLocale: () => "en",
    getUpdateState: async () => update,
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
  const { AboutSettingsPanel } = await import("~/components/settings/SettingsPanels");
  const { previewThemePalette } = await import("~/themePalette");
  const issues = new Set<string>();
  for (const width of [390, 1280]) {
    await page.viewport(width, 900);
    await using _screen = await render(
      <RegistryProvider>
        <div className="min-h-dvh bg-background text-foreground">
          <AboutSettingsPanel />
        </div>
      </RegistryProvider>,
    );
    await expect.element(page.getByText(/2\.0\.1/).first()).toBeVisible();
    await document.fonts.ready;
    for (const theme of APP_THEMES) {
      for (const mode of ["light", "dark"] as const) {
        if (getThemeColorsForAppearance(theme, mode) === null) continue;
        previewThemePalette(theme.id, mode);
        if (pictures) {
          await page.screenshot({
            path: `${pictures}/about-${width}-${theme.id}-${mode}.png`,
            animations: "disabled",
          } as never);
        }
        for (const issue of [
          ...contrastIssues(await takePicture()),
          ...layoutIssues(document.body),
        ]) {
          issues.add(`${theme.id} ${mode} ${width}: ${issue}`);
        }
      }
    }
  }
  expect([...issues]).toEqual([]);
}, 300_000);
