import "~/index.css";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { ToastProvider } from "../ui/toast";
import { FirstRunGate } from "./FirstRunGate";

const seenKey = "t3code:mac-permissions-seen";

function desktopPermissions(granted: boolean) {
  const readMacPermissions = vi.fn(async () => ({
    permissions: [{ id: "accessibility", granted, optional: false }],
    needsRestart: false,
  }));
  const openMacPermissions = vi.fn(async () => true);
  vi.stubGlobal("desktopBridge", { readMacPermissions, openMacPermissions });
  return {
    readMacPermissions,
    openMacPermissions,
    [Symbol.dispose]: () => {
      localStorage.removeItem(seenKey);
      vi.unstubAllGlobals();
    },
  };
}

async function launch(path = "/") {
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  return render(
    <ToastProvider>
      <FirstRunGate enabled hostedStatic={false}>
        <main>Workspace</main>
      </FirstRunGate>
    </ToastProvider>,
    { router: path },
  );
}

it("opens the permission card once for a completed setup with missing permissions", async () => {
  using bridge = desktopPermissions(false);
  await using screen = await launch();
  await expect.element(screen.getByText("Workspace")).toBeVisible();
  expect(bridge.openMacPermissions).toHaveBeenCalledExactlyOnceWith(null);
});

it("does not offer the card again after Not now and a reload", async () => {
  using bridge = desktopPermissions(false);
  {
    await using screen = await launch();
    await expect.element(screen.getByText("Workspace")).toBeVisible();
    // The button belongs to the native window. The renderer's work ends once it opens that window.
    expect(bridge.openMacPermissions).toHaveBeenCalledOnce();
  }
  await using reloaded = await launch();
  await expect.element(reloaded.getByText("Workspace")).toBeVisible();
  expect(bridge.openMacPermissions).toHaveBeenCalledOnce();
});

it("keeps the workspace when all required permissions are granted", async () => {
  using bridge = desktopPermissions(true);
  await using screen = await launch();
  await expect.element(screen.getByText("Workspace")).toBeVisible();
  expect(bridge.readMacPermissions).toHaveBeenCalledOnce();
  expect(bridge.openMacPermissions).not.toHaveBeenCalled();
});

it("keeps a direct link", async () => {
  using bridge = desktopPermissions(false);
  await using screen = await launch("/?prompt=hello");
  await expect.element(screen.getByText("Workspace")).toBeVisible();
  expect(bridge.readMacPermissions).not.toHaveBeenCalled();
  expect(bridge.openMacPermissions).not.toHaveBeenCalled();
});

it("offers Show in Finder after the permission card closes and keeps the workspace usable", async () => {
  using bridge = desktopPermissions(false);
  const title = "Older copies of Fox are still on this computer.";
  const revealOlderFoxCopies = vi.fn(async () => {});
  let cardOpen = true;
  const markOlderFoxNoticeShown = vi.fn(async () => {});
  const readOlderFoxNotice = vi.fn(async () =>
    cardOpen
      ? { status: "pending" }
      : {
          status: "ready",
          title,
          description: "They cannot open your chats any more.",
          actionLabel: "Show in Finder",
        },
  );
  vi.stubGlobal("desktopBridge", {
    readMacPermissions: bridge.readMacPermissions,
    openMacPermissions: bridge.openMacPermissions,
    readOlderFoxNotice,
    markOlderFoxNoticeShown,
    revealOlderFoxCopies,
  });
  await using screen = await launch();
  await expect.element(screen.getByText("Workspace")).toBeVisible();
  await expect.poll(() => readOlderFoxNotice.mock.calls.length).toBeGreaterThan(0);
  expect(bridge.openMacPermissions).toHaveBeenCalledOnce();
  expect(markOlderFoxNoticeShown).not.toHaveBeenCalled();
  await expect.element(page.getByText(title)).not.toBeInTheDocument();
  cardOpen = false;
  await expect.element(page.getByText(title)).toBeVisible();
  expect(markOlderFoxNoticeShown).toHaveBeenCalledOnce();
  await page.getByRole("button", { name: "Show in Finder" }).click();
  expect(revealOlderFoxCopies).toHaveBeenCalledOnce();
  await expect.element(page.getByText(title)).not.toBeInTheDocument();
});
