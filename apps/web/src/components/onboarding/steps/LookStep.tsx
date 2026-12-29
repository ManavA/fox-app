import { useGT } from "gt-react";

import { useTheme } from "../../../hooks/useTheme";
import { getThemeDefinition, type ThemeAppearance } from "../../../themePalette";
import { TerminalLookRow } from "../../settings/TerminalLookCard";
import { useThemeGroups } from "../../settings/themeGroups";
import { ThemePicker } from "../../settings/ThemePicker";
import {
  getThemeCardDefinition,
  previewColorsOf,
  STANDARD_THEME_CARDS,
  type ThemeMode,
} from "../../settings/ThemePreviewCircles";
import { ThemeWireframe } from "../../settings/ThemeWireframe";
import { toastManager } from "../../ui/toast";
import { ChoiceTiles } from "./ChoiceTiles";
import type { GhosttyLook } from "./useGhosttyLook";

const DEFAULT_CARD = STANDARD_THEME_CARDS[0]!;

function themeColors(themeId: string | null, appearance: ThemeAppearance) {
  const definition = themeId === null ? null : getThemeDefinition(themeId);
  const card = definition === null ? DEFAULT_CARD : getThemeCardDefinition(definition);
  return previewColorsOf(card, appearance) ?? card.previews[0]!.colors;
}

/** Light or dark, and the colours. Each choice applies at once. */
export function LookStep({ ghostty }: { readonly ghostty: GhosttyLook }) {
  const gt = useGT();
  const { appearanceMode, resolvedTheme, setAppearanceMode, setTheme, theme, themeHalves } =
    useTheme();
  const groups = useThemeGroups();
  const base = getThemeDefinition(theme)?.id ?? null;
  const owners = { light: themeHalves?.light ?? base, dark: themeHalves?.dark ?? base };
  const report = (saved: boolean) => {
    if (saved) return;
    toastManager.add({
      type: "error",
      title: gt`Couldn’t save theme selection`,
      description: gt`Try again.`,
    });
  };
  const modes: Record<ThemeMode, string> = {
    system: gt`System`,
    light: gt`Light`,
    dark: gt`Dark`,
  };

  return (
    <>
      <ChoiceTiles
        legend={gt`Light or dark`}
        className="grid-cols-3"
        value={appearanceMode}
        onChange={(mode) => report(setAppearanceMode(mode))}
        options={(["system", "light", "dark"] as const).map((mode) => ({
          value: mode,
          label: modes[mode],
          preview: (
            <ThemeWireframe
              className="h-14"
              panes={
                mode === "system"
                  ? [
                      { clip: "left", colors: themeColors(owners.light, "light") },
                      { clip: "right", colors: themeColors(owners.dark, "dark") },
                    ]
                  : [{ colors: themeColors(owners[mode], mode) }]
              }
            />
          ),
        }))}
      />
      <section className="mt-5 space-y-2">
        <h2 className="text-sm font-medium">{gt`Colors`}</h2>
        {ghostty.look === null ? null : (
          <TerminalLookRow
            look={ghostty.look}
            actionLabel={gt`Use my Ghostty look`}
            disabled={ghostty.isBusy}
            onUse={ghostty.use}
            onUndo={ghostty.undo}
          />
        )}
        <ThemePicker
          groups={groups}
          appearance={resolvedTheme}
          owners={owners}
          onChoose={({ id }) => report(setTheme(id ?? appearanceMode))}
          className="h-[clamp(9rem,calc(100dvh-33rem),20rem)] overflow-y-auto rounded-2xl border border-border/70 p-3"
        />
      </section>
    </>
  );
}
