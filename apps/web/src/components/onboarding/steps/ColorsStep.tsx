import { T, useGT } from "gt-react";
import { useState } from "react";

import { useTheme } from "../../../hooks/useTheme";
import { getThemeDefinition } from "../../../themePalette";
import { AppLookPicker } from "../../settings/AppLookPicker";
import { TerminalColorsSelect } from "../../settings/TerminalColorsSelect";
import { useThemeGroups } from "../../settings/themeGroups";
import { ThemeImportDialog } from "../../settings/ThemeImportDialog";
import { ThemeLivePreview } from "../../settings/ThemeLivePreview";
import { ThemePicker } from "../../settings/ThemePicker";
import { YourTerminalTheme } from "../../settings/YourTerminalTheme";
import { Button } from "../../ui/button";
import { toastManager } from "../../ui/toast";
import type { GhosttyLook } from "./useGhosttyLook";

/** All themes under a live preview, and the terminal's own colours. */
export function ColorsStep({ ghostty }: { readonly ghostty: GhosttyLook }) {
  const gt = useGT();
  const { appearanceMode, resolvedTheme, setTheme, theme, themeHalves } = useTheme();
  const groups = useThemeGroups();
  const [isImportOpen, setIsImportOpen] = useState(false);
  const base = getThemeDefinition(theme)?.id ?? null;

  const choose = (id: string | null) => {
    const saved = setTheme(id ?? appearanceMode);
    if (!saved) {
      toastManager.add({
        type: "error",
        title: gt`Couldn’t save theme selection`,
        description: gt`Try again.`,
      });
    }
    return saved;
  };

  return (
    <div className="space-y-3">
      <AppLookPicker />
      <ThemeLivePreview />
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-medium">
          <T>Terminal colors</T>
        </span>
        <TerminalColorsSelect look={ghostty.look} className="w-52" />
        <Button
          size="sm"
          variant="outline"
          className="ms-auto"
          onClick={() => setIsImportOpen(true)}
        >
          <T>Import theme</T>
        </Button>
      </div>
      <ThemePicker
        groups={groups}
        appearance={resolvedTheme}
        owners={{ light: themeHalves?.light ?? base, dark: themeHalves?.dark ?? base }}
        onChoose={({ id }) => choose(id)}
        terminalExtra={<YourTerminalTheme ghostty={ghostty} />}
        className="h-[clamp(7rem,calc(100dvh-33rem),30rem)] overflow-y-auto rounded-2xl border border-border/70 p-3 [@media(max-height:700px)]:h-[clamp(7rem,calc(100dvh-30rem),30rem)]"
      />
      <ThemeImportDialog
        open={isImportOpen}
        onOpenChange={setIsImportOpen}
        onImported={(imported) => choose(imported.id)}
        onImportedMany={([first]) => {
          if (first) choose(first.id);
        }}
        onLookApplied={() => {}}
      />
    </div>
  );
}
