import { userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import {
  endThemePreview,
  getThemeSnapshot,
  setAppearanceMode,
  setTheme,
  useTheme,
} from "../../hooks/useTheme";
import { getThemeDefinition, setTerminalColors } from "../../themePalette";
import { useThemeGroups } from "./themeGroups";
import { ThemeLivePreview } from "./ThemeLivePreview";
import { ThemePicker } from "./ThemePicker";

function Page() {
  const { theme, resolvedTheme, themeHalves } = useTheme();
  const base = getThemeDefinition(theme)?.id ?? null;
  return (
    <>
      <ThemeLivePreview />
      <ThemePicker
        groups={useThemeGroups()}
        appearance={resolvedTheme}
        owners={{ light: themeHalves?.light ?? base, dark: themeHalves?.dark ?? base }}
        onChoose={({ id }) => setTheme(id ?? "system")}
      />
    </>
  );
}

function withBasic() {
  setTheme("fox-basic");
  setAppearanceMode("dark");
  return {
    [Symbol.dispose]() {
      setTerminalColors("match");
      endThemePreview();
      localStorage.clear();
      setTheme("system");
      setAppearanceMode("system");
    },
  };
}

const shownTheme = () => document.documentElement.dataset.themeId;
const colorOf = (element: Element) => getComputedStyle(element).color;

it("shows the theme under the arrow keys, and Escape brings the chosen one back", async () => {
  using _theme = withBasic();
  await using screen = await render(<Page />);
  const chosen = shownTheme();
  const basic = screen.getByRole("radio", { name: "Basic" });
  await expect.element(basic).toBeChecked();
  (basic.element() as HTMLElement).focus();

  await userEvent.keyboard("{ArrowRight}{ArrowDown}");
  const chat = screen.getByRole("radio", { name: "T3 Chat" });
  await expect.element(chat).toHaveFocus();
  expect(shownTheme()).toBe("t3-chat");
  expect(getThemeSnapshot().theme).toBe("fox-basic");

  await userEvent.keyboard("{Escape}");
  expect(shownTheme()).toBe(chosen);
  await expect.element(basic).toBeChecked();

  await userEvent.keyboard("{ArrowRight}{Enter}");
  await expect.element(screen.getByRole("radio", { name: "Grove" })).toBeChecked();
  expect(getThemeSnapshot().theme).toBe("grove");
});

it("shows the theme under the pointer until it leaves", async () => {
  using _theme = withBasic();
  await using screen = await render(<Page />);
  const chosen = shownTheme();
  await screen.getByRole("radio", { name: "Synthwave" }).hover();
  await vi.waitFor(() => expect(shownTheme()).toBe("fox-synthwave"));
  await screen.getByText("Make the greeting warmer").hover();
  await vi.waitFor(() => expect(shownTheme()).toBe(chosen));
});

it("shows success in blue in the theme for red-green color blindness", async () => {
  using _theme = withBasic();
  await using screen = await render(<Page />);
  const done = screen.getByText("Done").element();
  await screen.getByRole("radio", { name: "Red-green safe" }).click();
  await vi.waitFor(() => {
    const [red, green, blue] = colorOf(done)
      .match(/[\d.]+/g)!
      .map(Number);
    expect(blue).toBeGreaterThan(Math.max(red!, green!));
  });
});

it("keeps the terminal's own colors while the theme changes", async () => {
  using _theme = withBasic();
  await using screen = await render(<Page />);
  setTerminalColors("fox-dracula");
  const terminal = () =>
    getComputedStyle(document.documentElement).getPropertyValue("--terminal-background");
  const dracula = terminal();
  await screen.getByRole("radio", { name: "Nord" }).click();
  expect(shownTheme()).toBe("fox-nord");
  expect(terminal()).toBe(dracula);
  setTerminalColors("match");
  expect(terminal()).not.toBe(dracula);
});
