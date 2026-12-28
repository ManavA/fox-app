import type { TerminalLook } from "@t3tools/contracts/terminalLook";
import {
  MAX_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
  type ClientSettingsPatch,
} from "@t3tools/contracts/settings";
import {
  readGhosttyLook,
  readItermColors,
  terminalLookSource,
  terminalLookTheme,
} from "@t3tools/shared/terminalLook";
import * as Schema from "effect/Schema";
import { msg, type M } from "gt-react";

import {
  resolveTerminalFontPreference,
  resolveTerminalFontSizePreference,
  TYPOGRAPHY_ADVANCED_STORAGE_KEY,
} from "../appearanceFonts";
import { readLocalStorageValue, writeLocalStorageValue } from "../hooks/useLocalStorage";
import { getClientSettings, updateClientSettings } from "../hooks/useSettings";
import {
  getRenderedAppearance,
  getThemeSnapshot,
  readThemeHalvesRaw,
  refreshTheme,
  setAppearanceMode,
  setTheme,
  setThemeHalf,
} from "../hooks/useTheme";
import {
  getCustomThemes,
  getThemeModes,
  installCustomTheme,
  removeCustomTheme,
  updateCustomTheme,
  type ThemeDefinition,
} from "../themePalette";

/** What the Ghostty on this computer looks like. Null in a browser or without a Ghostty config. */
export async function findTerminalLook(): Promise<TerminalLook | null> {
  return (await window.desktopBridge?.readGhosttyLook?.()) ?? null;
}

/** The look in a chosen file, or null when the file is a JSON theme. */
export async function terminalLookOfFile(
  file: { readonly name: string; readonly text: string; readonly look?: TerminalLook | undefined },
  resolve: M,
): Promise<TerminalLook | null> {
  if (file.look) return file.look;
  switch (terminalLookSource(file.name, file.text)) {
    case "ghostty":
      return readGhosttyLook([{ path: file.name, text: file.text }]);
    case "iterm2": {
      const look = readItermColors(file.text, file.name);
      if (!look) throw new Error(resolve(msg("That file has no terminal colors.")));
      return look;
    }
    case null:
      return null;
  }
}

function terminalSettingsPatch(look: TerminalLook): ClientSettingsPatch {
  const cursor = {
    ...(look.cursorStyle ? { terminalCursorStyle: look.cursorStyle } : {}),
    ...(look.cursorBlink === undefined ? {} : { terminalCursorBlink: look.cursorBlink }),
  };
  if (look.fontFamily === undefined && look.fontSize === undefined) return cursor;
  const settings = getClientSettings();
  const advanced = readLocalStorageValue(TYPOGRAPHY_ADVANCED_STORAGE_KEY, false, Schema.Boolean);
  // The terminal has its own font only while fonts are separate, so carry over the half not named.
  const family = resolveTerminalFontPreference({
    advanced,
    code: settings.fontFamilyCode,
    terminal: settings.fontFamilyTerminal,
  });
  const size = resolveTerminalFontSizePreference({
    advanced,
    code: settings.fontSizeCode,
    terminal: settings.fontSizeTerminal,
  });
  writeLocalStorageValue(TYPOGRAPHY_ADVANCED_STORAGE_KEY, true, false, Schema.Boolean);
  return {
    ...cursor,
    fontFamilyTerminal: (look.fontFamily ?? family).slice(0, 200),
    fontSizeTerminal: Math.min(
      MAX_TERMINAL_FONT_SIZE,
      Math.max(MIN_TERMINAL_FONT_SIZE, look.fontSize ?? size),
    ),
  };
}

/** Adds the look to the saved themes, or updates it there, and changes nothing else. */
export function saveTerminalLook(look: TerminalLook, resolve: M) {
  const parsed = terminalLookTheme(look, resolve);
  const installed = getCustomThemes().some((theme) => theme.id === parsed.id);
  return { theme: installed ? updateCustomTheme(parsed) : installCustomTheme(parsed), installed };
}

/**
 * Adds the look as a theme, switches to it, and sets the terminal font and cursor it names.
 * Applying the same look again updates its theme.
 */
export async function applyTerminalLook(look: TerminalLook, resolve: M): Promise<ThemeDefinition> {
  const { theme, installed } = saveTerminalLook(look, resolve);
  const [mode, otherMode] = getThemeModes(theme);
  if (otherMode) {
    setTheme(theme.id);
  } else if (mode) {
    setThemeHalf(mode, theme.id);
    if (getRenderedAppearance() !== mode) setAppearanceMode(mode);
  }
  if (installed) refreshTheme();
  await updateClientSettings(terminalSettingsPatch(look));
  return theme;
}

const themeChoice = () => JSON.stringify([getThemeSnapshot().theme, readThemeHalvesRaw()]);

/**
 * Applies a look and returns what takes it back: the theme, the light or dark mode, and the
 * terminal font and cursor from before. A theme or mode the person picks after the look stays.
 */
export async function applyTerminalLookWithUndo(
  look: TerminalLook,
  resolve: M,
): Promise<() => Promise<void>> {
  const before = getThemeSnapshot();
  const halves = readThemeHalvesRaw();
  const library = getCustomThemes();
  const advanced = readLocalStorageValue(TYPOGRAPHY_ADVANCED_STORAGE_KEY, false, Schema.Boolean);
  const { fontFamilyTerminal, fontSizeTerminal, terminalCursorStyle, terminalCursorBlink } =
    getClientSettings();

  const theme = await applyTerminalLook(look, resolve);
  const applied = themeChoice();
  const appliedMode = getThemeSnapshot().appearanceMode;

  return async () => {
    const keepsMode = getThemeSnapshot().appearanceMode !== appliedMode;
    const mode = keepsMode ? getThemeSnapshot().appearanceMode : before.appearanceMode;
    if (themeChoice() === applied) {
      setTheme(before.theme);
      for (const appearance of ["light", "dark"] as const) {
        const half = halves[appearance];
        if (half !== undefined) setThemeHalf(appearance, half);
      }
    }
    setAppearanceMode(mode);
    const replaced = library.find(({ id }) => id === theme.id);
    if (replaced) updateCustomTheme(replaced);
    else removeCustomTheme(theme.id);
    refreshTheme();
    writeLocalStorageValue(TYPOGRAPHY_ADVANCED_STORAGE_KEY, advanced, false, Schema.Boolean);
    await updateClientSettings({
      fontFamilyTerminal,
      fontSizeTerminal,
      terminalCursorStyle,
      terminalCursorBlink,
    });
  };
}
