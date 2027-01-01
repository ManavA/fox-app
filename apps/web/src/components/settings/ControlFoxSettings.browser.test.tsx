import { RegistryProvider } from "@effect/atom-react";
import type { AccessEnvironment } from "@t3tools/client-runtime/access-matrix";
import { PrimaryConnectionTarget } from "@t3tools/client-runtime/connection";
import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { AuthSessionId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import * as Option from "effect/Option";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render, stubGlobal } from "../../../test/render";
import {
  __resetClientSettingsPersistenceForTests,
  __setClientSettingsForTests,
} from "../../hooks/useSettings";
import { ControlFoxSettings } from "./ControlFoxSettings";
import { previewThemePalette } from "../../themePalette";

const environmentId = EnvironmentId.make("control-test");
const entry = {
  target: new PrimaryConnectionTarget({
    environmentId,
    label: "Fox",
    httpBaseUrl: "http://localhost:4444",
    wsBaseUrl: "ws://localhost:4444",
  }),
  profile: Option.none(),
  enabled: true,
};
const session = {
  sessionId: AuthSessionId.make("outside-agent"),
  subject: "mcp-client",
  scopes: [AuthOrchestrationReadScope],
  method: "bearer-access-token" as const,
  client: { deviceType: "bot" as const, label: "Sample agent" },
  issuedAt: "2026-12-30T10:00:00.000Z",
  expiresAt: "2027-01-06T10:00:00.000Z",
  lastConnectedAt: null,
  current: false,
  connected: false,
};
const environment: AccessEnvironment = {
  environmentId,
  label: "Fox",
  machine: "desktop",
  online: true,
  read: "ready",
  retrying: false,
  failure: null,
  canWrite: true,
  canCreateLink: true,
  approvalRequired: true,
  scopes: [AuthOrchestrationReadScope],
  lists: {
    clientSessions: [session],
    connectDevices: null,
    connectDeviceRequests: [],
    pairingLinks: [],
  },
};

it("shows setup, dashboard navigation, and removal of the selected agent", async () => {
  const onRemove = vi.fn();
  await using screen = await render(
    <RegistryProvider>
      <main className="mx-auto min-h-dvh max-w-3xl bg-background px-4 py-10 text-foreground">
        <ControlFoxSettings environment={environment} entry={entry} onRemove={onRemove} />
      </main>
    </RegistryProvider>,
  );
  await expect
    .element(screen.getByRole("heading", { name: "Let another agent control Fox" }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "Open dashboard" }))
    .toHaveAttribute("href", "http://localhost:4444/api/control/dashboard");
  await expect.element(screen.getByRole("button", { name: "Copy command" })).toBeVisible();
  await expect.element(screen.getByText("View computer")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Remove" }));
  expect(onRemove).toHaveBeenCalledWith({ environment, sessions: [session], approved: null });

  const pictures = import.meta.env.VITE_CONTROL_FOX_PICTURES;
  if (pictures) {
    try {
      for (const [view, width, dark] of [
        ["light", 1000, false],
        ["dark", 1000, true],
        ["small", 390, false],
      ] as const) {
        previewThemePalette("t3-code", dark ? "dark" : "light");
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        await page.viewport(width, 480);
        await document.fonts.ready;
        expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
        await page.screenshot({
          path: `${pictures}/settings-${view}.png`,
          animations: "disabled",
        } as never);
      }
    } finally {
      previewThemePalette("t3-code", "light");
    }
  }
});

it("opens the primary Electron dashboard with the current privacy setting", async () => {
  const openControlDashboard = vi.fn(async () => true);
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, broadcastMode: true });
  onTestFinished(__resetClientSettingsPersistenceForTests);
  using _bridge = stubGlobal("desktopBridge", { openControlDashboard });
  await using screen = await render(
    <RegistryProvider>
      <ControlFoxSettings environment={environment} entry={entry} onRemove={vi.fn()} />
    </RegistryProvider>,
  );
  await screen.getByRole("button", { name: "Open dashboard" }).click();
  expect(openControlDashboard).toHaveBeenCalledWith({ environmentId, hidePrivateDetails: true });
});
