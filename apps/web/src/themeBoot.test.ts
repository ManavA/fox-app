import { describe, expect, it, vi } from "vite-plus/test";

import { APP_THEMES } from "@t3tools/shared/themeCollection";
import indexHtml from "../index.html?raw";
import { readAppearanceModePreference, readThemePreference } from "./hooks/useTheme";
import {
  CUSTOM_THEMES_STORAGE_KEY,
  getThemeColorsForMode,
  invalidateCustomThemes,
  resolveThemeAppearance,
  THEME_APPEARANCE_MODE_STORAGE_KEY,
  THEME_FOLLOW_SYSTEM_STORAGE_KEY,
  THEME_HALVES_STORAGE_KEY,
  toCanonicalThemeColor,
} from "./themePalette";

const THEME_STORAGE_KEY = "t3code:theme";

const bootScript = (() => {
  const match = indexHtml.match(/<script>([\s\S]*?)<\/script>/);
  if (!match?.[1]) throw new Error("Could not find the inline boot script in index.html");
  return match[1];
})();

type BootResult = {
  isDark: boolean;
  themeId: string | undefined;
  themeSelected: string | undefined;
  backgroundColor: string;
  bootVariables: Record<string, string>;
  metaContent: string | null;
};

function runBootScript(options: {
  storage?: Record<string, string>;
  storageThrows?: boolean;
  prefersDark: boolean;
}): BootResult {
  const classes = new Set<string>();
  const bootVariables: Record<string, string> = {};
  const meta = {
    content: null as string | null,
    setAttribute(_name: string, value: string) {
      this.content = value;
    },
  };
  const documentElement = {
    dataset: {} as Record<string, string | undefined>,
    classList: {
      add: (name: string) => void classes.add(name),
      remove: (name: string) => void classes.delete(name),
      toggle: (name: string, force?: boolean) => {
        const next = force ?? !classes.has(name);
        if (next) classes.add(name);
        else classes.delete(name);
        return next;
      },
    },
    style: {
      backgroundColor: "",
      setProperty: (name: string, value: string) => {
        bootVariables[name] = value;
      },
    },
  };
  const fakeDocument = {
    documentElement,
    querySelectorAll: (selector: string) => (selector === 'meta[name="theme-color"]' ? [meta] : []),
  };
  const fakeWindow = {
    localStorage: {
      getItem: (key: string): string | null => {
        if (options.storageThrows) throw new Error("storage blocked");
        return options.storage?.[key] ?? null;
      },
    },
    matchMedia: () => ({ matches: options.prefersDark }),
  };

  const fakeCss = {
    supports: (property: string, value: string) =>
      property === "color" && toCanonicalThemeColor(value) !== null,
  };

  new Function("window", "document", "CSS", bootScript)(fakeWindow, fakeDocument, fakeCss);

  return {
    isDark: classes.has("dark"),
    themeId: documentElement.dataset.themeId,
    themeSelected: documentElement.dataset.themeSelected,
    backgroundColor: documentElement.style.backgroundColor,
    bootVariables,
    metaContent: meta.content,
  };
}

function runtimeChoice(storage: Record<string, string>, prefersDark: boolean) {
  vi.stubGlobal("window", {
    localStorage: { getItem: (key: string) => storage[key] ?? null },
    matchMedia: () => ({ matches: prefersDark }),
  });
  invalidateCustomThemes();
  try {
    const theme = readThemePreference();
    const mode = readAppearanceModePreference(theme);
    return {
      theme,
      appearance: resolveThemeAppearance(theme, prefersDark, mode === "system", mode),
    };
  } finally {
    vi.unstubAllGlobals();
    invalidateCustomThemes();
  }
}

const ROSEWOOD_DUAL = {
  id: "rosewood",
  label: "Rosewood",
  appearance: "light",
  colors: { canvas: "#f8fbff", text: "#10243d", accent: "#5b6cff" },
  variants: { dark: { canvas: "#101827", text: "#eef5ff", accent: "#7c93ff" } },
};
const CHARCOAL_DARK_ONLY = {
  id: "charcoal",
  label: "Charcoal",
  appearance: "dark",
  colors: { canvas: "#1c1210", text: "#ffe8d9", accent: "#ff7a45" },
};

describe("index.html boot script", () => {
  const parityCases: ReadonlyArray<{
    name: string;
    storage: Record<string, string>;
    prefersDark: boolean;
  }> = [
    { name: "no stored preference on a dark OS", storage: {}, prefersDark: true },
    { name: "no stored preference on a light OS", storage: {}, prefersDark: false },
    {
      name: "a dark-only theme of the collection stays dark on a light OS",
      storage: { [THEME_STORAGE_KEY]: "fox-synthwave" },
      prefersDark: false,
    },
    {
      name: "T3 Chat follows a dark OS",
      storage: { [THEME_STORAGE_KEY]: "t3-chat", [THEME_FOLLOW_SYSTEM_STORAGE_KEY]: "true" },
      prefersDark: true,
    },
    {
      name: "an explicit global dark mode applies to T3 Chat",
      storage: {
        [THEME_STORAGE_KEY]: "t3-chat",
        [THEME_APPEARANCE_MODE_STORAGE_KEY]: "dark",
        [THEME_FOLLOW_SYSTEM_STORAGE_KEY]: "false",
      },
      prefersDark: false,
    },
    {
      name: "a dual-mode custom theme follows the OS",
      storage: {
        [THEME_STORAGE_KEY]: "rosewood",
        [THEME_FOLLOW_SYSTEM_STORAGE_KEY]: "true",
        [CUSTOM_THEMES_STORAGE_KEY]: JSON.stringify([ROSEWOOD_DUAL]),
      },
      prefersDark: true,
    },
    {
      name: "a dark-only custom theme stays dark on a light OS",
      storage: {
        [THEME_STORAGE_KEY]: "charcoal",
        [THEME_FOLLOW_SYSTEM_STORAGE_KEY]: "true",
        [CUSTOM_THEMES_STORAGE_KEY]: JSON.stringify([CHARCOAL_DARK_ONLY]),
      },
      prefersDark: false,
    },
    {
      name: "follow-system off keeps an explicit light preference on a dark OS",
      storage: { [THEME_STORAGE_KEY]: "light", [THEME_FOLLOW_SYSTEM_STORAGE_KEY]: "false" },
      prefersDark: true,
    },
    {
      name: "a bare dark preference stays dark on a light OS",
      storage: { [THEME_STORAGE_KEY]: "dark" },
      prefersDark: false,
    },
  ];

  it.each(parityCases)("matches the runtime appearance: $name", ({ storage, prefersDark }) => {
    const boot = runBootScript({ storage, prefersDark });
    expect(boot.isDark).toBe(runtimeChoice(storage, prefersDark).appearance === "dark");
  });

  it.each([
    { name: "light", prefersDark: false, background: "#fafafa" },
    { name: "dark", prefersDark: true, background: "#1c1d20" },
  ])("starts with Fox when nobody chose a theme, in $name", ({ prefersDark, background }) => {
    const boot = runBootScript({ storage: {}, prefersDark });
    expect(boot.themeId).toBe("fox-default");
    expect(boot.backgroundColor).toBe(background);
    expect(boot.metaContent).toBe(background);
    expect(boot.bootVariables["--boot-background"]).toBe(background);
    expect(runtimeChoice({}, prefersDark)).toEqual({
      theme: "fox-default",
      appearance: prefersDark ? "dark" : "light",
    });
  });

  it.each([
    { name: "the stock look", storage: { [THEME_STORAGE_KEY]: "system" }, theme: "system" },
    { name: "the stock look in dark", storage: { [THEME_STORAGE_KEY]: "dark" }, theme: "dark" },
    { name: "OLED", storage: { [THEME_STORAGE_KEY]: "fox-basic" }, theme: "fox-basic" },

    { name: "another theme", storage: { [THEME_STORAGE_KEY]: "grove" }, theme: "grove" },
    {
      name: "a theme for dark alone, over the stock look",
      storage: { [THEME_HALVES_STORAGE_KEY]: '{"dark":"grove"}' },
      theme: "system",
    },
  ])("keeps $name for a person who chose it", ({ storage, theme }) => {
    expect(runtimeChoice(storage, false).theme).toBe(theme);
    expect(runBootScript({ storage, prefersDark: false }).themeId).toBe(
      theme === "grove" || theme === "fox-basic" ? theme : undefined,
    );
  });

  it("keeps the boot colours of every theme in sync with its palette", () => {
    for (const theme of APP_THEMES) {
      for (const mode of ["light", "dark"] as const) {
        const colors = getThemeColorsForMode(theme, mode);
        const boot = runBootScript({
          storage: {
            [THEME_STORAGE_KEY]: theme.id,
            [THEME_APPEARANCE_MODE_STORAGE_KEY]: mode,
          },
          prefersDark: mode === "dark",
        });
        expect(boot.themeId).toBe(theme.id);
        if (colors === null) {
          expect(boot.isDark, theme.id).toBe(theme.appearance === "dark");
          continue;
        }
        expect(boot.isDark).toBe(mode === "dark");
        expect(boot.bootVariables["--boot-background"]).toBe(colors.canvas);
        expect(boot.bootVariables["--boot-foreground"]).toBe(colors.text);
        expect(boot.bootVariables["--boot-accent"]).toBe(colors.accent);
        expect(boot.backgroundColor).toBe(colors.chrome);
        expect(boot.metaContent).toBe(colors.chrome);
      }
    }
  });
});
