import type { TerminalLook, TerminalLookColors } from "@t3tools/contracts/terminalLook";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import {
  localizedError,
  mixThemeRgbColors,
  themeColorToHex,
  themeRelativeLuminance,
  themeRgbToHexColor,
  type ThemeRgbColor,
} from "./themeColors.ts";
import { parseThemeFile, themeIdFromName, THEME_FILE_VERSION } from "./themeFile.ts";
import type { ThemeAppearance, ThemeDefinition } from "./themePalettes.ts";
import { parseVsCodeThemeFile, truncateThemeName, vsCodeColorToHex } from "./vscodeThemeImport.ts";

// Ghostty's own defaults, for the colors a config leaves out.
const GHOSTTY_BACKGROUND = "#282c34";
const GHOSTTY_FOREGROUND = "#ffffff";
const GHOSTTY_PALETTE = [
  "#1d1f21",
  "#cc6666",
  "#b5bd68",
  "#f0c674",
  "#81a2be",
  "#b294bb",
  "#8abeb7",
  "#c5c8c6",
  "#666666",
  "#d54e53",
  "#b9ca4a",
  "#e7c547",
  "#7aa6da",
  "#c397d8",
  "#70c0b1",
  "#eaeaea",
];

/** Reads files for the parser, so it runs the same over a disk, one picked file, or a test. */
export interface TerminalLookFiles {
  /** The text of `path`, or null when there is none. `from` is the file that names it. */
  readonly read: (
    path: string,
    from: string,
  ) => Promise<{ readonly path: string; readonly text: string } | null>;
  /** The text of a Ghostty theme, by name or absolute path. */
  readonly readTheme: (name: string) => Promise<string | null>;
}

const NO_FILES: TerminalLookFiles = {
  read: () => Promise.resolve(null),
  readTheme: () => Promise.resolve(null),
};

type GhosttyEntry = readonly [key: string, value: string];

function unquote(value: string): string {
  return value.length >= 2 && value.startsWith('"') && value.endsWith('"')
    ? value.slice(1, -1)
    : value;
}

function ghosttyEntries(source: string): GhosttyEntry[] {
  return source
    .replace(/^\uFEFF/, "")
    .split("\n")
    .flatMap((raw): GhosttyEntry[] => {
      const line = raw.trim();
      const separator = line.indexOf("=");
      if (line.startsWith("#") || separator <= 0) return [];
      return [[line.slice(0, separator).trim(), unquote(line.slice(separator + 1).trim())]];
    });
}

// These four X11 colors differ from the CSS colors of the same name.
const X11_COLORS: Readonly<Record<string, string>> = {
  gray: "#bebebe",
  green: "#00ff00",
  maroon: "#b03060",
  purple: "#a020f0",
};

function ghosttyColor(value: string): string | null {
  const hex = value.replace(/^#/, "").toLowerCase();
  if (/^[0-9a-f]{6}$/.test(hex)) return `#${hex}`;
  if (/^[0-9a-f]{3}$/.test(hex)) return `#${[...hex].map((digit) => digit + digit).join("")}`;
  const name = value.toLowerCase().replaceAll(" ", "").replace("grey", "gray");
  if (!/^[a-z]+\d*$/.test(name)) return null;
  const shade = /^gray(\d{1,3})$/.exec(name);
  if (shade) {
    const channel = Math.round(Math.min(100, Number(shade[1])) * 2.55);
    return themeRgbToHexColor({ r: channel, g: channel, b: channel });
  }
  return X11_COLORS[name] ?? themeColorToHex(name);
}

function hexToRgb(hex: string): ThemeRgbColor {
  const value = Number.parseInt(hex.slice(1), 16);
  return { r: value >> 16, g: (value >> 8) & 255, b: value & 255 };
}

function appearanceOf(background: string): ThemeAppearance {
  return themeRelativeLuminance(hexToRgb(background)) < 0.179 ? "dark" : "light";
}

const COLOR_KEYS = new Set([
  "background",
  "foreground",
  "cursor-color",
  "selection-background",
  "palette",
]);

function ghosttyColors(
  entries: ReadonlyArray<GhosttyEntry>,
  skipped: Set<string>,
): TerminalLookColors {
  const colors = new Map<string, string>();
  const palette = [...GHOSTTY_PALETTE];
  for (const [key, value] of entries) {
    if (!COLOR_KEYS.has(key)) continue;
    if (key === "palette") {
      const separator = value.indexOf("=");
      const index = Number(value.slice(0, separator).trim() || Number.NaN);
      const color = ghosttyColor(value.slice(separator + 1).trim());
      if (value === "") palette.splice(0, 16, ...GHOSTTY_PALETTE);
      else if (separator > 0 && color && index >= 0 && index < 16) palette[index] = color;
      else skipped.add(index >= 16 && index < 256 ? "palette 16-255" : key);
      continue;
    }
    const color = value === "" ? null : ghosttyColor(value);
    if (color) colors.set(key, color);
    else colors.delete(key);
    if (value !== "" && !color) skipped.add(key);
  }
  const cursor = colors.get("cursor-color");
  const selection = colors.get("selection-background");
  return {
    background: colors.get("background") ?? GHOSTTY_BACKGROUND,
    foreground: colors.get("foreground") ?? GHOSTTY_FOREGROUND,
    ...(cursor ? { cursor } : {}),
    ...(selection ? { selection } : {}),
    palette,
  };
}

function ghosttyThemeNames(value: string): Readonly<Record<ThemeAppearance, string>> {
  const pair: Partial<Record<ThemeAppearance, string>> = {};
  for (const part of value.split(",")) {
    const match = /^\s*(light|dark)\s*[:=]\s*(.*?)\s*$/.exec(part);
    if (match) pair[match[1] as ThemeAppearance] = unquote(match[2]!);
  }
  const { light, dark } = pair;
  return light && dark ? { light, dark } : { light: value, dark: value };
}

export interface GhosttyConfigFile {
  readonly path: string;
  readonly text: string;
}

/**
 * The look a Ghostty config gives its terminal. `configs` are the config files Ghostty would
 * load, in its order. `pixelsPerPoint` is the size of a Ghostty font point on that computer.
 */
export async function readGhosttyLook(
  configs: ReadonlyArray<GhosttyConfigFile>,
  files: TerminalLookFiles = NO_FILES,
  pixelsPerPoint = 1,
): Promise<TerminalLook> {
  const entries: GhosttyEntry[] = [];
  const missing: string[] = [];
  // Ghostty reads included files after everything that names them, each one once.
  let includes: Array<{ readonly path: string; readonly from: string }> = [];
  const load = (file: GhosttyConfigFile) => {
    for (const entry of ghosttyEntries(file.text)) {
      if (entry[0] !== "config-file") entries.push(entry);
      else if (entry[1] === "") includes = [];
      else includes.push({ path: entry[1], from: file.path });
    }
  };
  for (const file of configs) load(file);
  const loaded = new Set(configs.map((file) => file.path));
  while (includes.length > 0) {
    const next = includes.shift()!;
    const optional = next.path.startsWith("?");
    const path = unquote(optional ? next.path.slice(1) : next.path);
    const file = await files.read(path, next.from);
    if (!file) {
      if (!optional) missing.push(path);
    } else if (!loaded.has(file.path)) {
      loaded.add(file.path);
      load(file);
    }
  }

  const last = (key: string) => entries.findLast((entry) => entry[0] === key)?.[1] || undefined;
  const skipped = new Set<string>();
  const theme = last("theme");
  const names = theme === undefined ? null : ghosttyThemeNames(theme);
  const themed = async (name: string | undefined) => {
    const text = name === undefined ? undefined : await files.readTheme(name);
    if (text === null) missing.push(name!);
    return [...ghosttyEntries(text ?? ""), ...entries];
  };

  let shared: ReadonlyArray<GhosttyEntry>;
  let colors: Pick<TerminalLook, "light" | "dark">;
  if (names && names.light !== names.dark) {
    const light = await themed(names.light);
    const dark = await themed(names.dark);
    colors = { light: ghosttyColors(light, skipped), dark: ghosttyColors(dark, skipped) };
    shared = [...light, ...dark];
  } else {
    shared = await themed(names?.light);
    const only = ghosttyColors(shared, skipped);
    colors = { [appearanceOf(only.background)]: only };
  }

  const families: string[] = [];
  for (const [key, value] of entries) {
    if (key !== "font-family") continue;
    if (value === "") families.length = 0;
    else families.push(value);
  }
  const fontSize = Number(last("font-size"));
  const cursor = last("cursor-style");
  const blink = last("cursor-style-blink");
  const cursorStyle =
    cursor === "block" || cursor === "bar" || cursor === "underline" ? cursor : undefined;
  if (cursor !== undefined && !cursorStyle) skipped.add("cursor-style");

  const used = new Set([
    ...COLOR_KEYS,
    "theme",
    "font-family",
    "font-size",
    "cursor-style",
    "cursor-style-blink",
  ]);
  for (const [key, value] of shared) if (!used.has(key) && value !== "") skipped.add(key);

  const fileName = (path: string) => path.split(/[\\/]/).at(-1)!;
  // A theme file picked on its own is named by its file.
  const own = fileName(configs[0]?.path ?? "config").replace(/\.ghostty$/, "");
  const label = names
    ? [...new Set([names.light, names.dark])].map(fileName).join(" / ")
    : own === "config"
      ? "Ghostty"
      : own;
  return {
    source: "ghostty",
    name: truncateThemeName(label) || "Ghostty",
    ...colors,
    ...(families.length > 0 ? { fontFamily: families.join(", ") } : {}),
    ...(fontSize > 0 ? { fontSize: Math.round(fontSize * pixelsPerPoint) } : {}),
    ...(cursorStyle ? { cursorStyle } : {}),
    ...(blink === "true" || blink === "false" ? { cursorBlink: blink === "true" } : {}),
    notCarried: [...skipped].sort(),
    missing,
  };
}

function decodeXml(value: string): string {
  return value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

function itermColor(body: string): string | null {
  const field = (name: string) =>
    new RegExp(`<key>${name}</key>\\s*<(?:real|integer|string)>([^<]*)<`).exec(body)?.[1]?.trim();
  const channels = ["Red", "Green", "Blue"].map((name) =>
    Number(field(`${name} Component`) || Number.NaN),
  );
  if (!channels.every(Number.isFinite)) return null;
  const space = field("Color Space") === "P3" ? "display-p3" : "srgb";
  return vsCodeColorToHex(`color(${space} ${channels.join(" ")})`);
}

const ITERM_COLORS = /^(?:Background|Foreground|Cursor|Selection|Ansi (?:\d|1[0-5])) Color$/;

/** Reads an iTerm2 `.itermcolors` file. Null when it is not one. */
export function readItermColors(source: string, name: string): TerminalLook | null {
  const sets: Record<ThemeAppearance | "both", Map<string, string>> = {
    both: new Map(),
    light: new Map(),
    dark: new Map(),
  };
  const skipped = new Set<string>();
  for (const [, rawKey, body] of source.matchAll(
    /<key>([^<]* Color(?: \((?:Light|Dark)\))?)<\/key>\s*<dict>([\s\S]*?)<\/dict>/g,
  )) {
    const [, key, mode] = /^(.*?)(?: \((Light|Dark)\))?$/.exec(decodeXml(rawKey!))!;
    const color = itermColor(body!);
    if (!color || !ITERM_COLORS.test(key!)) skipped.add(key!);
    else sets[mode === "Light" ? "light" : mode === "Dark" ? "dark" : "both"].set(key!, color);
  }
  const colorsOf = (set: ReadonlyMap<string, string>): TerminalLookColors | null => {
    const read = (key: string) => set.get(`${key} Color`) ?? sets.both.get(`${key} Color`);
    const background = read("Background");
    const foreground = read("Foreground");
    if (!background || !foreground) return null;
    const cursor = read("Cursor");
    const selection = read("Selection");
    return {
      background,
      foreground,
      ...(cursor ? { cursor } : {}),
      ...(selection ? { selection } : {}),
      palette: GHOSTTY_PALETTE.map((fallback, index) => read(`Ansi ${index}`) ?? fallback),
    };
  };
  const light = sets.light.size > 0 ? colorsOf(sets.light) : null;
  const dark = sets.dark.size > 0 ? colorsOf(sets.dark) : null;
  const only = light && dark ? null : (light ?? dark ?? colorsOf(sets.both));
  if (!only && !(light && dark)) return null;
  return {
    source: "iterm2",
    name: truncateThemeName(name.replace(/\.itermcolors$/i, "").trim()) || "iTerm2",
    ...(only ? { [appearanceOf(only.background)]: only } : { light: light!, dark: dark! }),
    notCarried: [...skipped].sort(),
    missing: [],
  };
}

/** Whether a picked file is one of the terminal files read here rather than a JSON theme. */
export function terminalLookSource(name: string, text: string): TerminalLook["source"] | null {
  if (/\.itermcolors$/i.test(name) || /^\s*<\?xml/.test(text)) return "iterm2";
  if (/^\s*[{[]/.test(text) || /\.jsonc?$/i.test(name)) return null;
  return ghosttyEntries(text).some(([key]) => /^[a-z][a-z0-9-]*$/.test(key)) ? "ghostty" : null;
}

function lookColorsTheme(
  colors: TerminalLookColors,
  appearance: ThemeAppearance,
  resolve: M,
): ThemeDefinition {
  const { background, foreground, cursor, palette } = colors;
  const mixed = (amount: number) =>
    themeRgbToHexColor(mixThemeRgbColors(hexToRgb(background), hexToRgb(foreground), amount));
  const theme = parseVsCodeThemeFile(
    {
      name: "Terminal",
      type: appearance,
      colors: {
        "editor.background": background,
        "editor.foreground": foreground,
        "terminal.background": background,
        focusBorder: palette[4],
        "button.background": palette[4],
        "textLink.foreground": palette[12],
        "editorError.foreground": palette[1],
        "editorWarning.foreground": palette[3],
        "sideBar.background": mixed(0.04),
        "panel.border": mixed(0.14),
        "list.hoverBackground": mixed(0.08),
        "list.activeSelectionBackground": mixed(0.14),
      },
    },
    resolve,
  );
  return {
    ...theme,
    // The terminal keeps the exact colors, even ones the app would adjust to read better.
    colors: {
      ...theme.colors,
      terminalForeground: foreground,
      terminalCursor: cursor ?? foreground,
      terminalSelection: colors.selection ?? mixed(0.25),
    },
  };
}

/** Builds the Fox theme for a look, with a light and a dark side when the look has both. */
export function terminalLookTheme(look: TerminalLook, resolve: M = mSource): ThemeDefinition {
  const modes = (["light", "dark"] as const).flatMap((appearance) => {
    const colors = look[appearance];
    return colors
      ? [{ appearance, colors, theme: lookColorsTheme(colors, appearance, resolve) }]
      : [];
  });
  const [base, variant] = modes;
  if (!base) throw localizedError(resolve, msg("That file has no terminal colors."));
  return parseThemeFile(
    {
      version: THEME_FILE_VERSION,
      // Apart from an editor theme of the same name, so importing the look again updates only its own.
      id: `${themeIdFromName(look.name).slice(0, 39)}-terminal`,
      name: look.name,
      appearance: base.appearance,
      colors: base.theme.colors,
      ...(variant ? { variants: { [variant.appearance]: variant.theme.colors } } : {}),
      terminalPalette: Object.fromEntries(
        modes.map(({ appearance, colors }) => [appearance, colors.palette]),
      ),
    },
    resolve,
  );
}
