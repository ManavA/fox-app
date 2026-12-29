import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";
import { act, render } from "../../test/render";
import { dispatchCommandPalette } from "../commandPaletteStore";
import { getThemeSnapshot, setAppearanceMode, setTheme } from "../hooks/useTheme";
import { CommandPalette } from "./CommandPaletteHost";

it("previews a highlighted theme, restores it on dismissal, and saves it on Enter", async () => {
  const previous = getThemeSnapshot();
  setAppearanceMode("dark");
  setTheme("fox-basic");
  try {
    await using _screen = await render(
      <CommandPalette>
        <main>Workspace</main>
      </CommandPalette>,
    );
    const shown = () => document.documentElement.dataset.themeId;
    const input = page.getByRole("combobox");
    const open = async () => {
      await act(() => dispatchCommandPalette({ _tag: "OpenChangeTheme" }));
      await expect.element(input).toHaveFocus();
      await expect.element(input).toHaveAttribute("placeholder", "Search themes");
    };
    const previewWithKeyboard = async () => {
      await input.fill("Nord");
      await expect.element(page.getByRole("option", { name: /^Nord/ })).toBeVisible();
      await userEvent.keyboard("{ArrowDown}");
      await expect.poll(shown).toBe("fox-nord");
      expect(getThemeSnapshot().theme).toBe("fox-basic");
    };

    await act(() => dispatchCommandPalette({ _tag: "SetOpen", open: true }));
    await input.fill(">change theme");
    const changeTheme = page.getByRole("option", { name: /^Change theme(?:\s|$)/ });
    await expect.element(changeTheme).toBeVisible();
    await changeTheme.click();
    await expect.element(input).toHaveAttribute("placeholder", "Search themes");
    await previewWithKeyboard();
    await userEvent.keyboard("{Escape}");
    await expect.poll(shown).toBe("fox-basic");

    await act(() => dispatchCommandPalette({ _tag: "SetOpen", open: false }));
    await expect.element(input).not.toBeInTheDocument();
    await open();
    await input.fill("Nord");
    await page.getByRole("option", { name: /^Nord/ }).hover();
    await expect.poll(shown).toBe("fox-nord");
    await act(() => dispatchCommandPalette({ _tag: "SetOpen", open: false }));
    await expect.poll(shown).toBe("fox-basic");

    await expect.element(input).not.toBeInTheDocument();
    await open();
    await previewWithKeyboard();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => getThemeSnapshot().theme).toBe("fox-nord");
    await expect.element(input).not.toBeInTheDocument();
    expect(shown()).toBe("fox-nord");
  } finally {
    setTheme(previous.theme);
    setAppearanceMode(previous.appearanceMode);
  }
});
