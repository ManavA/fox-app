import { ChatDetail, CodeTheme } from "@t3tools/contracts/settings";
import { useGT, useMessages } from "gt-react";

import { persistClientSettingsPatch, useClientSettings } from "../../../hooks/useSettings";
import { useTheme } from "../../../hooks/useTheme";
import { CODE_THEME_NAMES, codePreviewColors } from "../../../lib/codeThemes";
import { getThemeDefinition, type ThemeAppearance } from "../../../themePalette";
import { CHAT_DETAIL_LABELS } from "../../chat/ChatDetailMenu";
import {
  getThemeCardDefinition,
  MAINTAINER_THEMES,
  previewColorsOf,
  STANDARD_THEME_CARDS,
  type ThemeMode,
} from "../../settings/ThemePreviewCircles";
import { TerminalLookRow } from "../../settings/TerminalLookCard";
import { ThemeWireframe } from "../../settings/ThemeWireframe";
import { toastManager } from "../../ui/toast";
import { ChoiceTiles } from "./ChoiceTiles";
import type { GhosttyLook } from "./useGhosttyLook";
import { ChatSteps, CodeLines } from "./SetupDrawings";

const DEFAULT_CARD = STANDARD_THEME_CARDS[0]!;

function themeColors(themeId: string | null, appearance: ThemeAppearance) {
  const definition = themeId === null ? null : getThemeDefinition(themeId);
  const card = definition === null ? DEFAULT_CARD : getThemeCardDefinition(definition);
  return previewColorsOf(card, appearance) ?? card.previews[0]!.colors;
}

/** Light or dark, the theme, the code colors and the chat detail. Each choice applies at once. */
export function LookStep({ ghostty }: { readonly ghostty: GhosttyLook }) {
  const gt = useGT();
  const m = useMessages();
  const { appearanceMode, resolvedTheme, setAppearanceMode, setTheme, theme, themeHalves } =
    useTheme();
  const codeTheme = useClientSettings((settings) => settings.codeTheme);
  const chatDetail = useClientSettings((settings) => settings.chatDetail);

  const base = getThemeDefinition(theme)?.id ?? null;
  const owner = {
    light: themeHalves?.light ?? base,
    dark: themeHalves?.dark ?? base,
  };
  const isMix = owner.light !== owner.dark;
  const offered = MAINTAINER_THEMES.map(({ id, label }) => ({ id, label }));
  const own = isMix || owner.light === null ? null : getThemeDefinition(owner.light);
  if (own !== null && !offered.some(({ id }) => id === own.id)) {
    offered.push({ id: own.id, label: own.label });
  }

  const reportFailure = () =>
    toastManager.add({
      type: "error",
      title: gt`Couldn’t save theme selection`,
      description: gt`Try again.`,
    });
  const modes: Record<ThemeMode, string> = {
    system: gt`System`,
    light: gt`Light`,
    dark: gt`Dark`,
  };

  return (
    <>
      {ghostty.look === null ? null : (
        <TerminalLookRow
          look={ghostty.look}
          actionLabel={gt`Use my Ghostty look`}
          disabled={ghostty.isBusy}
          onUse={ghostty.use}
          onUndo={ghostty.undo}
        />
      )}
      <ChoiceTiles
        legend={gt`Light or dark`}
        className="grid-cols-3"
        value={appearanceMode}
        onChange={(mode) => {
          if (!setAppearanceMode(mode)) reportFailure();
        }}
        options={(["system", "light", "dark"] as const).map((mode) => ({
          value: mode,
          label: modes[mode],
          preview: (
            <ThemeWireframe
              className="h-14"
              panes={
                mode === "system"
                  ? [
                      { clip: "left", colors: themeColors(owner.light, "light") },
                      { clip: "right", colors: themeColors(owner.dark, "dark") },
                    ]
                  : [{ colors: themeColors(owner[mode], mode) }]
              }
            />
          ),
        }))}
      />
      <ChoiceTiles
        legend={gt`Theme`}
        className="grid-cols-3 sm:grid-flow-col sm:auto-cols-fr sm:grid-cols-none"
        value={isMix ? null : (owner.light ?? DEFAULT_CARD.id)}
        onChange={(id) => {
          if (!setTheme(id === DEFAULT_CARD.id ? appearanceMode : id)) reportFailure();
        }}
        options={[DEFAULT_CARD, ...offered].map(({ id, label }) => ({
          value: id,
          label,
          preview: (
            <ThemeWireframe
              className="h-10"
              panes={[{ colors: themeColors(id === DEFAULT_CARD.id ? null : id, resolvedTheme) }]}
            />
          ),
        }))}
      />
      <ChoiceTiles
        legend={gt`Code colors`}
        className="grid-cols-5"
        value={codeTheme}
        onChange={(next) => persistClientSettingsPatch({ codeTheme: next })}
        options={CodeTheme.literals.map((value) => ({
          value,
          label: CODE_THEME_NAMES[value],
          preview: <CodeLines colors={codePreviewColors(value, resolvedTheme)} />,
        }))}
      />
      <ChoiceTiles
        legend={gt`How much of the agent's work a chat shows`}
        className="grid-cols-3"
        value={chatDetail}
        onChange={(next) => persistClientSettingsPatch({ chatDetail: next })}
        options={ChatDetail.literals.map((value) => ({
          value,
          label: m(CHAT_DETAIL_LABELS[value]),
          preview: <ChatSteps detail={value} />,
        }))}
      />
    </>
  );
}
