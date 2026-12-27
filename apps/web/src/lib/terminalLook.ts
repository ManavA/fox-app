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
  refreshTheme,
  setAppearanceMode,
  setTheme,
  setThemeHalf,
} from "../hooks/useTheme";
import {
  getCustomThemes,
  getThemeModes,
  installCustomTheme,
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

/**
 * Adds the look as a theme, switches to it, and sets the terminal font and cursor it names.
 * Applying the same look again updates its theme.
 */
export async function applyTerminalLook(look: TerminalLook, resolve: M): Promise<ThemeDefinition> {
  const parsed = terminalLookTheme(look, resolve);
  const installed = getCustomThemes().some((theme) => theme.id === parsed.id);
  const theme = installed ? updateCustomTheme(parsed) : installCustomTheme(parsed);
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
