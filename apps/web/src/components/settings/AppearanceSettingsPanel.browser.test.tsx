import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { readGhosttyLook } from "@t3tools/shared/terminalLook";
import { APP_THEMES } from "@t3tools/shared/themeCollection";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render, stubGlobal } from "../../../test/render";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { getThemeSnapshot, setAppearanceMode, setTheme } from "../../hooks/useTheme";
import {
  getCustomThemes,
  getThemeDefinition,
  installCustomTheme,
  removeCustomThemes,
} from "../../themePalette";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { ToastProvider } from "../ui/toast";
import { AppearanceSettingsPanel } from "./AppearanceSettingsPanel";
import { useSettingsRestore } from "./SettingsPanels";
import { SettingsScopeProvider } from "./SettingsScopeContext";

function RestoreDeviceDefaults() {
  const { changedSettingLabels, restoreDefaults } = useSettingsRestore();
  return (
    <button
      type="button"
      disabled={changedSettingLabels.length === 0}
      onClick={() => void restoreDefaults()}
    >
      Restore device defaults
    </button>
  );
}

function AppearanceFixture() {
  return (
    <SettingsScopeProvider search={{}} onChange={() => {}} deviceOnly>
      <ToastProvider>
        <AppearanceSettingsPanel />
        <RestoreDeviceDefaults />
        <ConfirmDialogHost />
      </ToastProvider>
    </SettingsScopeProvider>
  );
}

it("filters themes, changes only the requested appearance, and resets theme and terminal colors", async () => {
  const previous = getThemeSnapshot();
  setTheme("fox-basic");
  setAppearanceMode("dark");
  const own = installCustomTheme({
    ...getThemeDefinition("fox-basic")!,
    id: "my-theme",
    label: "My theme",
  });
  try {
    await using _screen = await render(<AppearanceFixture />);
    const search = page.getByRole("searchbox", { name: "Search themes" });
    const noLook = page.getByText(/no Ghostty look was found/);
    await expect.element(noLook).toBeVisible();
    await search.fill("My theme");
    await expect.element(page.getByRole("heading", { name: "Your themes" })).toBeVisible();
    await expect.element(page.getByText("No theme has that name.")).not.toBeInTheDocument();
    const useFor = page.getByLabelText("Use a theme for");
    await useFor.getByRole("button", { name: "Dark" }).click();
    await page.getByText("My theme", { exact: true }).click();
    expect(getThemeSnapshot()).toMatchObject({
      theme: "fox-basic",
      themeHalves: { dark: own.id },
    });
    await search.fill("Nord");
    await expect.element(page.getByRole("radio", { name: "OLED" })).not.toBeInTheDocument();
    await page.getByRole("radio", { name: /^Nord/ }).click();
    expect(getThemeSnapshot()).toMatchObject({
      theme: "fox-basic",
      themeHalves: { dark: "fox-nord" },
    });

    await useFor.getByRole("button", { name: "Light" }).click();
    await page.getByRole("radio", { name: /^Nord/ }).click();
    await expect.element(page.getByText("Nord has no light version")).toBeVisible();
    expect(getThemeSnapshot().themeHalves?.light).toBeUndefined();

    const terminal = page.getByRole("combobox", { name: "Terminal colors" });
    await terminal.click();
    await page.getByRole("option", { name: "Dracula" }).click();
    await expect.element(terminal).toHaveTextContent("Dracula");

    const restore = page.getByRole("button", { name: "Restore device defaults" });
    await restore.click();
    const confirm = page.getByRole("alertdialog");
    await confirm.getByRole("button", { name: "Confirm" }).click();
    await expect
      .poll(() => getThemeSnapshot())
      .toMatchObject({
        theme: "fox-default",
        themeHalves: null,
        appearanceMode: "system",
      });

    await expect.element(terminal).toHaveTextContent("Match the theme");
  } finally {
    removeCustomThemes([own.id]);
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    setTheme(previous.theme);
    setAppearanceMode(previous.appearanceMode);
  }
});

it("finds every bundled theme by its name", async () => {
  await using _screen = await render(<AppearanceFixture />);
  const search = page.getByRole("searchbox", { name: "Search themes" });
  const picker = page.getByRole("radiogroup", { name: "Theme", exact: true });
  for (const { label } of APP_THEMES) {
    await search.fill(label.toLowerCase());
    await expect.element(picker.getByRole("radio", { name: label, exact: true })).toBeVisible();
    expect(picker.getByRole("radio").elements().length, label).toBeLessThan(APP_THEMES.length);
  }
});

it("can restore device defaults when terminal colors are the only change", async () => {
  setTheme("fox-default");
  setAppearanceMode("system");
  try {
    await using _screen = await render(<AppearanceFixture />);
    const terminal = page.getByRole("combobox", { name: "Terminal colors" });
    await terminal.click();
    await page.getByRole("option", { name: "Dracula" }).click();
    await page.getByRole("button", { name: "Restore device defaults" }).click();
    const confirm = page.getByRole("alertdialog");
    await expect.element(confirm.getByText("This will reset: Terminal colors.")).toBeVisible();
    await confirm.getByRole("button", { name: "Confirm" }).click();
    await expect.element(terminal).toHaveTextContent("Match the theme");
  } finally {
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  }
});

it("offers the detected terminal look and imports an iTerm2 color file", async () => {
  const look = await readGhosttyLook([
    { path: "config", text: "background = #151a20\nforeground = #ced4dd" },
  ]);
  using _bridge = stubGlobal("desktopBridge", {
    readGhosttyLook: async () => look,
    getClientSettings: async () => getClientSettings(),
    setClientSettings: async () => {},
  });
  const previous = getThemeSnapshot();
  try {
    await using _screen = await render(<AppearanceFixture />);
    await expect
      .element(page.getByRole("button", { name: "Use my terminal's look" }))
      .toBeEnabled();
    await expect.element(page.getByText(/no Ghostty look was found/)).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Add theme", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Add a theme" });
    const input = dialog.element().querySelector<HTMLInputElement>('input[type="file"]')!;
    const colors = new DataTransfer();
    const color = (name: string, component: number) =>
      `<key>${name} Color</key><dict>${["Red", "Green", "Blue"]
        .map((channel) => `<key>${channel} Component</key><real>${component}</real>`)
        .join("")}</dict>`;
    colors.items.add(
      new File(
        [
          `<?xml version="1.0"?><plist version="1.0"><dict>${color("Background", 0.2)}${color("Foreground", 0.9)}</dict></plist>`,
        ],
        "Sample terminal.itermcolors",
      ),
    );
    input.files = colors.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await dialog.getByRole("button", { name: "Use this look" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(getCustomThemes()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: "Sample terminal",
        }),
      ]),
    );
  } finally {
    removeCustomThemes(
      getCustomThemes()
        .filter(({ label }) => label === "Sample terminal")
        .map(({ id }) => id),
    );
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    setTheme(previous.theme);
    setAppearanceMode(previous.appearanceMode);
  }
});

it("switches among the three looks immediately", async () => {
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  try {
    await using _screen = await render(<AppearanceFixture />);
    const looks = page.getByRole("radiogroup", { name: "Look" });
    await expect.element(looks.getByRole("radio", { name: "Standard" })).toBeChecked();
    for (const name of ["Monospace", "Terminal", "Standard"]) {
      const choice = looks.getByRole("radio", { name });
      await looks.getByText(name, { exact: true }).click();
      await expect.element(choice).toBeChecked();
      expect(getClientSettings()).toHaveProperty("look", name.toLowerCase());
    }
  } finally {
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  }
});

it("applies the theme and its look in one choice", async () => {
  const previous = getThemeSnapshot();
  try {
    setTheme("fox-default");
    setAppearanceMode("dark");
    await using _screen = await render(<AppearanceFixture />);
    await page.getByRole("radio", { name: /^Hacker/ }).click();
    expect(getThemeSnapshot().theme).toBe("fox-hacker");
    await expect.poll(() => getClientSettings().look).toBe("terminal");
    await page.getByRole("radio", { name: /^OLED/ }).click();
    expect(getThemeSnapshot().theme).toBe("fox-basic");
    await expect.poll(() => getClientSettings().look).toBe("standard");
  } finally {
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    setTheme(previous.theme);
    setAppearanceMode(previous.appearanceMode);
  }
});
