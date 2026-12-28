import { FOX_THEME_ID } from "@t3tools/shared/themePalettes";
import {
  STOCK_TERMINAL_PALETTES,
  THEME_GROUP_IDS,
  THEME_GROUPS,
  type ThemeGroupId,
} from "@t3tools/shared/themeCollection";
import { useGT } from "gt-react";

import { useCustomThemes } from "../../hooks/useCustomThemes";
import { useEnvironmentThemeDefinitions } from "../../hooks/useEnvironmentTheme";
import {
  getStandardPaintedThemeColors,
  getThemeColorsForMode,
  type ThemeAppearance,
  type ThemeDefinition,
} from "../../themePalette";

/** A theme in a picker. The stock look of Fox has no definition, and null for its id. */
export interface ThemeChoice {
  readonly id: string | null;
  readonly label: string;
  readonly theme: ThemeDefinition | null;
}

export interface ThemeChoiceGroup {
  readonly id: ThemeGroupId | "own";
  readonly label: string;
  readonly choices: ReadonlyArray<ThemeChoice>;
}

const choiceOf = (theme: ThemeDefinition): ThemeChoice => ({
  id: theme.id,
  label: theme.label,
  theme,
});

const GROUP_CHOICES = THEME_GROUP_IDS.map((id) => ({
  id,
  choices: THEME_GROUPS[id].map(choiceOf),
}));

/** Every theme to choose from, in the order all pickers show them. */
export function useThemeGroups(): ReadonlyArray<ThemeChoiceGroup> {
  const gt = useGT();
  const customThemes = useCustomThemes();
  const environmentThemes = useEnvironmentThemeDefinitions();
  const labels: Record<ThemeGroupId, string> = {
    fox: "Fox",
    "t3-code": "T3 Code",
    classics: gt({ context: "well-known colour themes" })`Classics`,
    vivid: gt({ context: "themes with strong colours" })`Vivid`,
    terminal: gt`Terminal`,
    accessible: gt({ context: "themes that are easier to see" })`Accessible`,
  };
  const own = [
    ...customThemes,
    // A saved theme wins over a published one with its id.
    ...environmentThemes.filter(({ id }) => !customThemes.some((theme) => theme.id === id)),
  ];
  return [
    ...GROUP_CHOICES.map((group) => ({
      ...group,
      label: labels[group.id],
      choices: group.choices.flatMap((choice) =>
        choice.id === FOX_THEME_ID
          ? [choice, { id: null, label: gt`Classic`, theme: null }]
          : [choice],
      ),
    })),
    ...(own.length > 0
      ? [{ id: "own" as const, label: gt`Your themes`, choices: own.map(choiceOf) }]
      : []),
  ];
}

export interface ThemeSwatchColors {
  readonly canvas: string;
  readonly panel: string;
  readonly line: string;
  readonly text: string;
  readonly accent: string;
  /** Red, green, yellow, blue and magenta of its terminal. */
  readonly signals: ReadonlyArray<string>;
}

/** What a swatch shows: the side of the theme for `appearance`, or the only one it has. */
export function swatchColorsOf(
  theme: ThemeDefinition | null,
  appearance: ThemeAppearance,
): ThemeSwatchColors {
  const mode =
    theme !== null && getThemeColorsForMode(theme, appearance) === null
      ? theme.appearance
      : appearance;
  const colors =
    theme === null
      ? getStandardPaintedThemeColors(mode)
      : (getThemeColorsForMode(theme, mode) ?? theme.colors);
  const palette = theme?.terminalPalette?.[mode] ?? STOCK_TERMINAL_PALETTES[mode];
  return {
    canvas: colors.canvas,
    panel: colors.surface,
    line: colors.border,
    text: colors.text,
    accent: colors.accent,
    signals: [1, 3, 2, 4, 5].map((index) => palette[index]!),
  };
}
