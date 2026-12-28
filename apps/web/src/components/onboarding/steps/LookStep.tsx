import { ChatDetail } from "@t3tools/contracts/settings";
import { useGT, useMessages } from "gt-react";

import { persistClientSettingsPatch, useClientSettings } from "../../../hooks/useSettings";
import { useTheme } from "../../../hooks/useTheme";
import { getThemeDefinition, type ThemeAppearance } from "../../../themePalette";
import { CHAT_DETAIL_LABELS } from "../../chat/ChatDetailMenu";
import {
  getThemeCardDefinition,
  MAINTAINER_THEMES,
  previewColorsOf,
  STANDARD_THEME_CARDS,
  type ThemeMode,
} from "../../settings/ThemePreviewCircles";
import { ThemeWireframe } from "../../settings/ThemeWireframe";
import { toastManager } from "../../ui/toast";
import { ChoiceTiles } from "./ChoiceTiles";
import { SetupCard } from "./SetupCard";
import { ChatSteps } from "./SetupDrawings";
import { ThemeSwatch } from "./ThemeSwatch";

const DEFAULT_CARD = STANDARD_THEME_CARDS[0]!;

function themeColors(themeId: string | null, appearance: ThemeAppearance) {
  const definition = themeId === null ? null : getThemeDefinition(themeId);
  const card = definition === null ? DEFAULT_CARD : getThemeCardDefinition(definition);
  return previewColorsOf(card, appearance) ?? card.previews[0]!.colors;
}

/** Light or dark, how much a chat shows, and the theme. Each choice applies at once. */
export function LookStep() {
  const gt = useGT();
  const m = useMessages();
  const { appearanceMode, resolvedTheme, setAppearanceMode, setTheme, theme, themeHalves } =
    useTheme();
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
    <SetupCard>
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
      <ChoiceTiles
        legend={gt`Theme`}
        className="snap-x auto-cols-[9.5rem] grid-flow-col overflow-x-auto scrollbar-none"
        value={isMix ? null : (owner.light ?? DEFAULT_CARD.id)}
        onChange={(id) => {
          if (!setTheme(id === DEFAULT_CARD.id ? appearanceMode : id)) reportFailure();
        }}
        options={[DEFAULT_CARD, ...offered].map(({ id, label }) => ({
          value: id,
          label,
          preview: (
            <ThemeSwatch
              appearance={resolvedTheme}
              colors={themeColors(id === DEFAULT_CARD.id ? null : id, resolvedTheme)}
            />
          ),
        }))}
      />
    </SetupCard>
  );
}
