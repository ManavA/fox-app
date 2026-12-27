import type { DesktopQuickTerminalState } from "@t3tools/contracts/ipc";
import { isModifierPairShortcut, type SnapShotKeyChord } from "@t3tools/contracts/settings";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useSnapShotShortcutRecorder } from "./useSnapShotShortcutRecorder";

export function QuickTerminalRow() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const shortcut = useClientSettings((settings) => settings.quickTerminalShortcut);
  const [state, setState] = useState<DesktopQuickTerminalState | null>(null);
  const [error, setError] = useState<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the desktop app whether it could take the shortcut
  useEffect(() => {
    let current = true;
    void window.desktopBridge?.getQuickTerminalState().then((next) => {
      if (current) setState(next);
    });
    return () => {
      current = false;
    };
  }, []);
  const save = async (next: SnapShotKeyChord | null) => {
    setError(null);
    const result = await window.desktopBridge?.setQuickTerminalShortcut(next);
    if (!result) return;
    setState(result);
    if (result.message === null) await updateClientSettings({ quickTerminalShortcut: next });
  };
  const { recording, hint, input } = useSnapShotShortcutRecorder({
    shortcut,
    name: gt`Quick terminal`,
    allowModifierPairs: false,
    onRecord: (next) => {
      if (!isModifierPairShortcut(next)) void save(next);
    },
    onStart: () => setError(null),
    onError: setError,
  });
  if (state === null) return null;
  return (
    <SettingsRow
      {...setting("quick-terminal")}
      description={gt`A shortcut that drops a terminal over any app, in the project you have open. Press it again to hide the terminal. Off until you set a shortcut.`}
      status={
        !state.supported
          ? gt`Not available on Wayland, which does not let an app place its own windows.`
          : recording
            ? (hint ?? gt`Press your shortcut. Esc cancels.`)
            : (error ?? state.message)
      }
      resetAction={
        shortcut !== null ? (
          <SettingResetButton
            ariaLabel={gt`Turn off the quick terminal`}
            onClick={() => void save(null)}
          />
        ) : null
      }
      control={state.supported ? input : null}
    />
  );
}
