import { redirect, useLocation } from "@tanstack/react-router";
import { describe, expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../test/render";
import { useCommitOnBlur } from "../hooks/useCommitOnBlur";
import { AppRouteModal } from "./AppRouteModal";

vi.mock("./chat/GlobalVoiceInputIndicator", () => ({ GlobalVoiceInputIndicator: () => null }));

function CommitOnBlurField({ onCommit }: { onCommit: (next: string) => void }) {
  return <input aria-label="Instructions" {...useCommitOnBlur("", onCommit)} />;
}

describe("AppRouteModal", () => {
  it("leaves the workspace usable and expands from the title bar", async () => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(1440, 900);
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
    };
    const onClick = vi.fn();
    await using _screen = await render(
      <>
        <button type="button" className="fixed start-0 top-0" onClick={onClick}>
          Workspace action
        </button>
        <AppRouteModal label="Settings">
          <header data-window-titlebar>Settings</header>
        </AppRouteModal>
      </>,
      { router: "/settings/general" },
    );
    const dialog = page.getByRole("dialog", { name: "Settings" });
    await expect.element(dialog).toBeVisible();
    await page.getByRole("button", { name: "Workspace action" }).click();
    expect(onClick).toHaveBeenCalledOnce();
    const original = dialog.element().getBoundingClientRect().width;
    await page.getByText("Settings", { exact: true }).dblClick();
    expect(dialog.element().getBoundingClientRect().width).toBeGreaterThan(original);
    await page.getByText("Settings", { exact: true }).dblClick();
    expect(dialog.element().getBoundingClientRect().width).toBe(original);
    await page.viewport(390, 500);
    await expect.poll(() => dialog.element().getBoundingClientRect().width).toBe(390);
    await expect.poll(() => dialog.element().getBoundingClientRect().height).toBe(500);
  });
  it("remembers the moved and resized window when it reopens", async () => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(1440, 900);
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
    };
    using _storage = {
      [Symbol.dispose]: () => localStorage.removeItem("t3code:work-window:geometry-test"),
    };
    const contents = (
      <AppRouteModal label="Settings" windowId="geometry-test">
        <header className="h-10" data-window-titlebar>
          Settings
        </header>
      </AppRouteModal>
    );
    await using _screen = await render(contents, { router: "/settings/general" });
    const dialog = page.getByRole("dialog", { name: "Settings" });
    const header = page.getByText("Settings", { exact: true });
    const position = () => dialog.element().getBoundingClientRect();
    const original = position();
    await header.hover({ position: { x: 20, y: 20 } });
    await commands.pointerDown();
    await header.hover({ position: { x: 85, y: 20 } });
    await commands.pointerUp();
    expect(position().x).toBeGreaterThan(original.x);

    await page.elementLocator(dialog.element().querySelector("[data-window-edge=e]")!).hover();
    await commands.pointerDown();
    await dialog.hover({ position: { x: original.width - 100, y: original.height / 2 } });
    await commands.pointerUp();
    const saved = position();
    expect(saved.width).toBeLessThan(original.width);

    await _screen.unmount();
    await using _reopened = await render(contents, { router: "/settings/general" });
    await expect.element(dialog).toBeVisible();
    expect(position().x).toBe(saved.x);
    expect(position().width).toBe(saved.width);
  });
  it("commits a focused field when Esc closes it", async () => {
    const onCommit = vi.fn();
    await using _screen = await render(
      <AppRouteModal label="Settings">
        <CommitOnBlurField onCommit={onCommit} />
      </AppRouteModal>,
      { router: "/settings/general" },
    );

    await page.getByRole("textbox", { name: "Instructions" }).fill("Keep titles short");
    await userEvent.keyboard("{Escape}");

    expect(onCommit).toHaveBeenCalledWith("Keep titles short");
  });

  // regression: #42075. Navigation: Back (mod+[) leaves the Settings route without closing the dialog.
  it("commits a focused field when the route goes back", async () => {
    const onCommit = vi.fn();
    function SettingsRoute() {
      const pathname = useLocation({ select: (location) => location.pathname });
      return pathname.startsWith("/settings") ? (
        <AppRouteModal label="Settings">
          <CommitOnBlurField onCommit={onCommit} />
        </AppRouteModal>
      ) : null;
    }
    await using screen = await render(<SettingsRoute />, { router: "/" });
    // The app redirects /settings, and the router skips onBeforeNavigate after a redirect.
    screen.router!.routeTree.update({
      beforeLoad: ({ location }: { location: { pathname: string } }) => {
        if (location.pathname === "/settings") throw redirect({ to: "/settings/general" });
      },
    });
    await screen.router!.navigate({ to: "/settings" });

    await page.getByRole("textbox", { name: "Instructions" }).fill("Keep titles short");
    screen.router!.history.back();

    await expect.element(page.getByRole("dialog", { name: "Settings" })).not.toBeInTheDocument();
    expect(onCommit).toHaveBeenCalledWith("Keep titles short");
  });

  // regression: #59813. The lg inset (40px) is shorter than the Linux and macOS titlebar (52px).
  it("clears a 52px native titlebar at lg width", async () => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(1200, 900);
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
    };
    Object.defineProperty(navigator, "windowControlsOverlay", {
      configurable: true,
      value: {
        visible: true,
        getTitlebarAreaRect: () => new DOMRect(0, 0, 1087, 52),
        addEventListener: () => {},
        removeEventListener: () => {},
      },
    });
    using _overlay = {
      [Symbol.dispose]: () => Reflect.deleteProperty(navigator, "windowControlsOverlay"),
    };
    await using _screen = await render(<AppRouteModal label="Settings">Settings</AppRouteModal>, {
      router: "/settings/general",
    });

    const dialog = page.getByRole("dialog", { name: "Settings" });
    await expect.element(dialog).toBeVisible();
    expect(dialog.element().getBoundingClientRect().top).toBeGreaterThanOrEqual(52);
  });
});
