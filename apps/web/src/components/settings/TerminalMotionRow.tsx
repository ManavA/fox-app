import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { useGT } from "gt-react";

import { Switch } from "../ui/switch";
import { useSearchableSetting } from "./settingsSearch";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

const KEYS = ["terminalCursorTrail", "terminalSmoothScrolling", "terminalCopyLight"] as const;

export function TerminalMotionRow() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const labels = {
    terminalCursorTrail: gt`Cursor trail`,
    terminalSmoothScrolling: gt`Smooth scrolling`,
    terminalCopyLight: gt`Light over copied text`,
  };
  return (
    <SettingsRow
      {...searchableSetting("terminal-motion")}
      resetAction={
        KEYS.some((key) => settings[key] !== DEFAULT_UNIFIED_SETTINGS[key]) ? (
          <SettingResetButton
            ariaLabel={gt`Reset terminal movement to default`}
            onClick={() =>
              updateSettings({
                terminalCursorTrail: DEFAULT_UNIFIED_SETTINGS.terminalCursorTrail,
                terminalSmoothScrolling: DEFAULT_UNIFIED_SETTINGS.terminalSmoothScrolling,
                terminalCopyLight: DEFAULT_UNIFIED_SETTINGS.terminalCopyLight,
              })
            }
          />
        ) : null
      }
      control={
        <div className="flex flex-col items-end gap-2">
          {KEYS.map((key) => (
            <label key={key} className="flex items-center gap-2 text-xs text-muted-foreground">
              {labels[key]}
              <Switch
                checked={settings[key]}
                onCheckedChange={(checked) => updateSettings({ [key]: Boolean(checked) })}
              />
            </label>
          ))}
        </div>
      }
    />
  );
}
