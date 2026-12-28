import { DEFAULT_UNIFIED_SETTINGS, TerminalOptionAsAlt } from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";
import { type Msg, msg, useGT, useLocale, useMessages } from "gt-react";

import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

export function TerminalPasteRow() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const enabled = useScopedSettings().confirmTerminalPaste;
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      {...setting("terminal-paste-confirmation")}
      description={gt`Ask before pasting text with line breaks or control characters, unless the program takes a paste as one block.`}
      resetAction={
        enabled !== DEFAULT_UNIFIED_SETTINGS.confirmTerminalPaste ? (
          <SettingResetButton
            ariaLabel={gt`Reset paste confirmation to default`}
            onClick={() =>
              updateSettings({
                confirmTerminalPaste: DEFAULT_UNIFIED_SETTINGS.confirmTerminalPaste,
              })
            }
          />
        ) : null
      }
      control={
        <Switch
          checked={enabled}
          onCheckedChange={(checked) => updateSettings({ confirmTerminalPaste: Boolean(checked) })}
          aria-label={gt`Confirm risky pastes`}
        />
      }
    />
  );
}

const OPTION_AS_ALT_NAMES: Record<TerminalOptionAsAlt, string | Msg> = {
  off: msg({ context: "which Option keys work as Alt" })`Neither`,
  left: msg({ context: "which Option keys work as Alt" })`Left Option`,
  right: msg({ context: "which Option keys work as Alt" })`Right Option`,
  both: msg({ context: "which Option keys work as Alt" })`Both`,
};
const isOptionAsAlt = Schema.is(TerminalOptionAsAlt);

export function TerminalOptionAsAltRow() {
  const gt = useGT();
  const m = useMessages();
  const setting = useSearchableSetting();
  const value = useScopedSettings().terminalOptionAsAlt;
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      {...setting("terminal-option-as-alt")}
      description={gt`Use Option for Alt shortcuts in terminal programs. That key then no longer types characters such as å.`}
      resetAction={
        value !== DEFAULT_UNIFIED_SETTINGS.terminalOptionAsAlt ? (
          <SettingResetButton
            ariaLabel={gt`Reset Option as Alt to default`}
            onClick={() =>
              updateSettings({ terminalOptionAsAlt: DEFAULT_UNIFIED_SETTINGS.terminalOptionAsAlt })
            }
          />
        ) : null
      }
      control={
        <Select
          value={value}
          onValueChange={(next) => {
            if (isOptionAsAlt(next)) updateSettings({ terminalOptionAsAlt: next });
          }}
        >
          <SelectTrigger size="sm" className="w-36" aria-label={gt`Option keys that work as Alt`}>
            <SelectValue>{m(OPTION_AS_ALT_NAMES[value])}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {TerminalOptionAsAlt.literals.map((option) => (
              <SelectItem key={option} value={option}>
                {m(OPTION_AS_ALT_NAMES[option])}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}

const HISTORY_LINE_CHOICES = [5_000, 10_000, 25_000, 50_000];

export function TerminalHistoryRow() {
  const gt = useGT();
  const locale = useLocale();
  const setting = useSearchableSetting();
  const mixed = useScopedSettingsMixed(["terminalHistoryLines"]);
  const lines = useScopedSettings().terminalHistoryLines;
  const updateSettings = useUpdateScopedSettings();
  const label = (count: number) => gt`${{ count: count.toLocaleString(locale) }} lines`;
  return (
    <SettingsRow
      serverScoped
      {...setting("terminal-history")}
      settingKeys={["terminalHistoryLines"]}
      description={gt`How far back you can scroll. More lines use more memory in each terminal. New terminals follow a change.`}
      resetAction={
        mixed || lines !== DEFAULT_UNIFIED_SETTINGS.terminalHistoryLines ? (
          <SettingResetButton
            ariaLabel={gt`Reset terminal history to default`}
            onClick={() =>
              updateSettings({
                terminalHistoryLines: DEFAULT_UNIFIED_SETTINGS.terminalHistoryLines,
              })
            }
          />
        ) : null
      }
      control={
        <Select
          value={mixed ? null : lines}
          onValueChange={(value) => {
            if (value !== null) updateSettings({ terminalHistoryLines: value });
          }}
        >
          <SelectTrigger size="sm" className="w-36" aria-label={gt`Terminal history`}>
            <SelectValue>{mixed ? gt`Mixed` : label(lines)}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {HISTORY_LINE_CHOICES.map((count) => (
              <SelectItem key={count} value={count}>
                {label(count)}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}
