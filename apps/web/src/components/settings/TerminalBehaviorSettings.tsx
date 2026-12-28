import { T, useGT } from "gt-react";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { isElectron } from "../../env";
import { isMacPlatform } from "../../lib/utils";
import { QuickTerminalRow } from "./QuickTerminalRow";
import {
  TerminalHistoryRow,
  TerminalOptionAsAltRow,
  TerminalPasteRow,
} from "./TerminalInputSettings";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";
import { useSearchableSetting } from "./settingsSearch";
import { ScopedSwitch } from "./ScopedSwitch";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { Switch } from "../ui/switch";

function TerminalInputHighlightingRow() {
  const setting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();
  return (
    <SettingsRow
      serverScoped
      {...setting("terminal-input-highlighting")}
      settingKeys={["terminalInputHighlighting"]}
      control={
        <ScopedSwitch
          settingKeys={["terminalInputHighlighting"]}
          checked={settings.terminalInputHighlighting}
          onCheckedChange={(checked) =>
            updateSettings({ terminalInputHighlighting: Boolean(checked) })
          }
          aria-label={gt`Highlight terminal input`}
        />
      }
    />
  );
}

function TerminalCommandMarksRow() {
  const setting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["terminalCommandMarks"]);
  const gt = useGT();
  return (
    <SettingsRow
      serverScoped
      {...setting("terminal-command-marks")}
      settingKeys={["terminalCommandMarks"]}
      description={gt`Mark each command as passed or failed, jump between commands, and copy one command's output. Works in zsh, bash and fish. Your shell files stay as they are. New terminals follow a change.`}
      resetAction={
        mixed || settings.terminalCommandMarks !== DEFAULT_UNIFIED_SETTINGS.terminalCommandMarks ? (
          <SettingResetButton
            ariaLabel={gt`Reset command marks to default`}
            onClick={() =>
              updateSettings({
                terminalCommandMarks: DEFAULT_UNIFIED_SETTINGS.terminalCommandMarks,
              })
            }
          />
        ) : null
      }
      control={
        <ScopedSwitch
          settingKeys={["terminalCommandMarks"]}
          checked={settings.terminalCommandMarks}
          onCheckedChange={(checked) => updateSettings({ terminalCommandMarks: Boolean(checked) })}
          aria-label={gt`Command marks`}
        />
      }
    />
  );
}

function TerminalCloseRow() {
  const setting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();
  return (
    <SettingsRow
      {...setting("terminal-close-confirmation")}
      description={<T>Ask before closing a terminal while a program runs in it.</T>}
      resetAction={
        settings.confirmTerminalClose !== DEFAULT_UNIFIED_SETTINGS.confirmTerminalClose ? (
          <SettingResetButton
            ariaLabel={gt`Reset terminal close confirmation to default`}
            onClick={() =>
              updateSettings({
                confirmTerminalClose: DEFAULT_UNIFIED_SETTINGS.confirmTerminalClose,
              })
            }
          />
        ) : null
      }
      control={
        <Switch
          checked={settings.confirmTerminalClose}
          onCheckedChange={(checked) => updateSettings({ confirmTerminalClose: Boolean(checked) })}
          aria-label={gt`Confirm terminal closing`}
        />
      }
    />
  );
}

export function TerminalBehaviorSettings() {
  return (
    <>
      <TerminalCommandMarksRow />
      <TerminalInputHighlightingRow />
      <TerminalHistoryRow />
      <TerminalPasteRow />
      <TerminalCloseRow />
      {isMacPlatform(navigator.platform) ? <TerminalOptionAsAltRow /> : null}
      {isElectron ? <QuickTerminalRow /> : null}
    </>
  );
}
