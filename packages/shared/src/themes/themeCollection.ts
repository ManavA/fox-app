import {
  BUILT_IN_THEMES,
  T3_CODE_DARK_THEME_COLORS,
  T3_CODE_LIGHT_THEME_COLORS,
  type ThemeAppearance,
  type ThemeColors,
  type ThemeDefinition,
  type ThemeTerminalPalette,
} from "../themePalettes.ts";
import { readableTerminalColors } from "../themeColors.ts";
import * as accessible from "./accessible.ts";
import { BASIC_THEME, FOX_THEME } from "./basic.ts";
import * as classics from "./classics.ts";
import * as quiet from "./quiet.ts";
import * as terminal from "./terminal.ts";
import { readableTheme, seedSyntax, type ThemeSeed } from "./themeSeed.ts";
import * as vivid from "./vivid.ts";

const T3_CODE_STATES = {
  light: {
    success: "#00bc7d",
    successForeground: "#007a55",
    info: "#2b7fff",
    infoForeground: "#1447e6",
    added: "#00bc7d",
    addedForeground: "#007a55",
    removed: "#fb2c36",
    removedForeground: "#c10007",
  },
  dark: {
    success: "#00bc7d",
    successForeground: "#00d492",
    info: "#2b7fff",
    infoForeground: "#51a2ff",
    added: "#00bc7d",
    addedForeground: "#00d492",
    removed: "#fb414a",
    removedForeground: "#ff6467",
  },
} as const;

// The colours of upstream's default code theme.
const T3_CODE_LIGHT_CODE: ThemeSeed["code"] = {
  text: "#0a0a0a",
  comment: "#737373",
  punctuation: "#636363",
  string: "#199f43",
  escape: "#16a994",
  number: "#1ca1c7",
  keyword: "#d32a61",
  operator: "#08c0ef",
  function: "#693acf",
  type: "#a631be",
  variable: "#d47628",
  property: "#d47628",
  builtin: "#d5901c",
  attribute: "#18a46c",
  tag: "#d5512f",
};
const T3_CODE_DARK_CODE: ThemeSeed["code"] = {
  text: "#fafafa",
  comment: "#737373",
  punctuation: "#636363",
  string: "#5ecc71",
  escape: "#61d5c0",
  number: "#68cdf2",
  keyword: "#ff678d",
  operator: "#08c0ef",
  function: "#9d6afb",
  type: "#d568ea",
  variable: "#ffa359",
  property: "#ffa359",
  builtin: "#ffab16",
  attribute: "#60d199",
  tag: "#ff855e",
};

/** The look T3 Code starts with, for people who come from there. */
export const T3_CODE_THEME: ThemeDefinition = {
  id: "fox-t3-code",
  label: "T3 Code",
  appearance: "light",
  colors: { ...T3_CODE_LIGHT_THEME_COLORS, messageSurface: "#ebebed" },
  variants: {
    dark: {
      ...T3_CODE_DARK_THEME_COLORS,
      canvas: "#000000",
      chrome: "#000000",
      toolbar: "#000000",
      terminalBackground: "#000000",
      messageSurface: "#1e1e1e",
      textMuted: "#a1a1a1",
      mutedForeground: "#a1a1a1",
    },
  },
  states: T3_CODE_STATES,
  syntax: {
    light: seedSyntax(T3_CODE_LIGHT_CODE, T3_CODE_STATES.light, T3_CODE_LIGHT_THEME_COLORS),
    dark: seedSyntax(T3_CODE_DARK_CODE, T3_CODE_STATES.dark, T3_CODE_DARK_THEME_COLORS),
  },
};

const stockPalette = (colors: ThemeColors, ansi: string): ThemeTerminalPalette =>
  readableTerminalColors({
    background: colors.terminalBackground,
    foreground: colors.terminalForeground,
    selection: colors.terminalSelection,
    palette: ansi.split(" "),
  }).palette;

/** The 16 ANSI colours of a theme without its own. */
export const STOCK_TERMINAL_PALETTES: Readonly<Record<ThemeAppearance, ThemeTerminalPalette>> = {
  light: stockPalette(
    T3_CODE_LIGHT_THEME_COLORS,
    "#000000 #cd3131 #107c10 #949800 #0451a5 #bc05bc #0598bc #555555 #666666 #cd3131 #14ce14 #b5ba00 #0451a5 #bc05bc #0598bc #a5a5a5",
  ),
  dark: stockPalette(
    T3_CODE_DARK_THEME_COLORS,
    "#000000 #cd3131 #0dbc79 #e5e510 #2472c8 #bc3fbc #11a8cd #e5e5e5 #666666 #f14c4c #23d18b #f5f543 #3b8eea #d670d6 #29b8db #e5e5e5",
  ),
};

export const THEME_GROUP_IDS = [
  "fox",
  "t3-code",
  "classics",
  "vivid",
  "terminal",
  "accessible",
] as const;
export type ThemeGroupId = (typeof THEME_GROUP_IDS)[number];

/** The bundled themes in picker order. */
export const THEME_GROUPS: Readonly<Record<ThemeGroupId, ReadonlyArray<ThemeDefinition>>> = {
  fox: [
    FOX_THEME,
    BASIC_THEME,
    quiet.MIDNIGHT_THEME,
    quiet.ESPRESSO_THEME,
    quiet.GRAPHITE_THEME,
  ].map(readableTheme),
  "t3-code": [T3_CODE_THEME, ...BUILT_IN_THEMES].map(readableTheme),
  classics: [
    classics.CATPPUCCIN_THEME,
    classics.TOKYO_NIGHT_THEME,
    classics.DRACULA_THEME,
    classics.NORD_THEME,
    classics.GRUVBOX_THEME,
    classics.ONE_THEME,
    classics.SOLARIZED_THEME,
    classics.KANAGAWA_THEME,
    classics.ROSE_PINE_THEME,
    classics.VESPER_THEME,
    classics.EVERFOREST_THEME,
    classics.AYU_THEME,
  ].map(readableTheme),
  vivid: [
    vivid.SYNTHWAVE_THEME,
    vivid.CANDY_THEME,
    vivid.DRAGON_THEME,
    vivid.RETRO_THEME,
    vivid.GAMING_THEME,
    vivid.RETRO_GAMING_THEME,
    vivid.FUTURISTIC_THEME,
    vivid.SAKURA_THEME,
    vivid.AURORA_THEME,
    vivid.VAPORWAVE_THEME,
  ].map(readableTheme),
  terminal: [
    terminal.AMBER_THEME,
    terminal.GREEN_PHOSPHOR_THEME,
    terminal.PAPER_THEME,
    terminal.HACKER_THEME,
  ].map(readableTheme),
  accessible: [
    accessible.RED_GREEN_SAFE_THEME,
    accessible.BLUE_YELLOW_SAFE_THEME,
    accessible.HIGH_CONTRAST_THEME,
  ].map(readableTheme),
};

export const APP_THEMES: ReadonlyArray<ThemeDefinition> = THEME_GROUP_IDS.flatMap(
  (group) => THEME_GROUPS[group],
);
