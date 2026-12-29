import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { useGT, useMessages } from "gt-react";

import { ScopedSwitch } from "./ScopedSwitch";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useSearchableSetting } from "./settingsSearch";
import { terminalHostUse } from "./terminalHostUse";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

export function KeepTerminalsRow() {
  const gt = useGT();
  const m = useMessages();
  const setting = useSearchableSetting();
  const { connectedEnvironments, configPending } = useSettingsScope();
  const settings = useScopedSettings();
  const mixed = useScopedSettingsMixed(["terminalHost"]);
  const updateSettings = useUpdateScopedSettings();

  const { canUse, reason, without } = terminalHostUse(
    connectedEnvironments.map(({ label, serverConfig }) => ({
      label,
      support: serverConfig?.environment.capabilities.terminalHost,
    })),
  );
  const status = configPending
    ? undefined
    : reason !== undefined
      ? m(reason)
      : without.length > 0
        ? gt`Has no effect on ${{ machines: without.join(", ") }}.`
        : undefined;
  return (
    <SettingsRow
      serverScoped
      settingKeys={["terminalHost"]}
      {...setting("keep-terminals-running")}
      description={gt`Normal shells go on through an update or a crash of Fox, but agents in a terminal end, and quitting Fox without “Keep working” ends them all. Turning this on or off affects only terminals you open afterwards and never ends a running one.`}
      status={status}
      resetAction={
        mixed || settings.terminalHost !== DEFAULT_UNIFIED_SETTINGS.terminalHost ? (
          <SettingResetButton
            ariaLabel={gt`Reset keep terminals running to default`}
            onClick={() => updateSettings({ terminalHost: DEFAULT_UNIFIED_SETTINGS.terminalHost })}
          />
        ) : null
      }
      control={
        <ScopedSwitch
          settingKeys={["terminalHost"]}
          checked={canUse && settings.terminalHost}
          disabled={!canUse}
          onCheckedChange={(checked) => updateSettings({ terminalHost: Boolean(checked) })}
          aria-label={gt`Keep terminals running when Fox restarts`}
        />
      }
    />
  );
}
