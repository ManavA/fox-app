import type { DesktopQuickTerminalState } from "@t3tools/contracts/ipc";
import {
  isModifierPairShortcut,
  type AlertMode,
  type SnapShotKeyChord,
} from "@t3tools/contracts/settings";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";
import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { unlockNotificationAudio } from "../../threadNotifications";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useSnapShotShortcutRecorder } from "./useSnapShotShortcutRecorder";

const modes = ["off", "quiet", "sound"] as const;

export function NotificationSettings() {
  const setting = useSearchableSetting();
  const gt = useGT();
  const settings = useClientSettings();
  const [permission, setPermission] = useState(() =>
    typeof Notification === "undefined" ? "denied" : Notification.permission,
  );
  const platform = window.desktopBridge?.getClientPlatform();
  const panelSupported = platform === "darwin" || platform === "linux";
  const labels: Record<AlertMode, string> = { off: gt`Off`, quiet: gt`Quiet`, sound: gt`Sound` };
  const rows = [
    { key: "needsYouAlert", label: gt`Needs you` },
    { key: "doneAlert", label: gt`Done` },
    { key: "failedAlert", label: gt`Failed` },
  ] as const;

  const requestPermission = () => {
    if (typeof Notification !== "undefined" && Notification.permission === "default") {
      void Notification.requestPermission().then(setPermission, () => setPermission("denied"));
    }
  };

  return (
    <>
      {rows.map(({ key, label }, index) => (
        <SettingsRow
          key={key}
          {...(index === 0 ? setting("thread-notifications") : {})}
          title={label}
          control={
            <Select
              value={settings[key]}
              onValueChange={(value) => {
                if (value !== "off" && value !== "quiet" && value !== "sound") return;
                if (value === "sound") unlockNotificationAudio();
                if (value !== "off") requestPermission();
                void updateClientSettings({ [key]: value });
              }}
            >
              <SelectTrigger size="sm" aria-label={label}>
                <SelectValue>{labels[settings[key]]}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {modes.map((mode) => (
                  <SelectItem key={mode} value={mode}>
                    {labels[mode]}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
      ))}
      {permission === "default" ? (
        <SettingsRow
          title={gt`Browser notifications`}
          control={
            <Button size="sm" variant="outline" onClick={requestPermission}>{gt`Allow`}</Button>
          }
        />
      ) : null}
      {panelSupported ? (
        <>
          <SettingsRow
            {...setting("attention-panel")}
            control={
              <Switch
                checked={settings.attentionPanelEnabled}
                aria-label={gt`Alert panel`}
                onCheckedChange={(attentionPanelEnabled) =>
                  void updateClientSettings({ attentionPanelEnabled })
                }
              />
            }
          />
          {settings.attentionPanelEnabled ? <AttentionShortcutSetting /> : null}
        </>
      ) : null}
    </>
  );
}

function AttentionShortcutSetting() {
  const setting = useSearchableSetting();
  const gt = useGT();
  const shortcut = useClientSettings((settings) => settings.attentionPanelShortcut);
  const [error, setError] = useState<string | null>(null);
  const [state, setState] = useState<DesktopQuickTerminalState | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads whether the OS can take the shortcut
  useEffect(() => {
    let current = true;
    void window.desktopBridge
      ?.getAttentionShortcutState?.()
      .then((next) => {
        if (current) setState(next);
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, []);
  const save = async (next: SnapShotKeyChord | null) => {
    setError(null);
    try {
      const result = await window.desktopBridge?.setAttentionShortcut?.(next);
      if (!result) return;
      setState(result);
      if (result.supported && result.message === null) {
        await updateClientSettings({ attentionPanelShortcut: next });
      }
    } catch {
      setError(gt`Could not set shortcut`);
    }
  };
  const { input, hint } = useSnapShotShortcutRecorder({
    shortcut,
    name: gt`Alert panel`,
    allowModifierPairs: false,
    onRecord: (next) => {
      if (!isModifierPairShortcut(next))
        void updateClientSettings({ attentionPanelShortcut: next });
    },
    onStart: () => setError(null),
    onError: setError,
  });
  return (
    <SettingsRow
      {...setting("attention-panel-shortcut")}
      status={
        state?.supported === false
          ? gt`Global shortcuts are unavailable here`
          : (error ?? hint ?? state?.message)
      }
      control={state?.supported ? input : null}
      resetAction={
        shortcut === null ? null : (
          <SettingResetButton
            ariaLabel={gt`Clear alert panel shortcut`}
            onClick={() => void save(null)}
          />
        )
      }
    />
  );
}
