import type { DesktopQuitAction, DesktopQuitSetting } from "@t3tools/contracts/ipc";
import { msg, T, useGT, useMessages } from "gt-react";
import { useEffect, useState } from "react";

import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const QUIT_ACTION_LABELS = {
  ask: msg("Ask"),
  keep: msg("Keep working"),
  stop: msg("Stop everything"),
} as const satisfies Record<DesktopQuitAction, string>;

const isQuitAction = (value: unknown): value is DesktopQuitAction =>
  typeof value === "string" && Object.hasOwn(QUIT_ACTION_LABELS, value);

export function QuitActionSetting() {
  const gt = useGT();
  const m = useMessages();
  const searchableSetting = useSearchableSetting();
  const [setting, setSetting] = useState<DesktopQuitSetting | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the desktop app what it does when it quits
  useEffect(() => {
    void window.desktopBridge?.getQuitSetting?.().then(setSetting);
  }, []);
  if (!setting?.supported) return null;

  const change = async (action: DesktopQuitAction) => {
    await window.desktopBridge?.setQuitAction?.(action);
    setSetting({ ...setting, action });
  };

  return (
    <SettingsRow
      {...searchableSetting("quit-action")}
      description={
        <T>
          Agents and terminals can go on in the background while Fox is closed. Computer control
          does not work then: while it is on, Fox stops everything unless you choose Keep working.
        </T>
      }
      status={
        setting.background ? (
          <T>The background service runs now. Your choice applies when you quit.</T>
        ) : setting.action === "keep" ? (
          <T>Computer control stops working the next time Fox opens.</T>
        ) : null
      }
      control={
        <Select
          value={setting.action}
          onValueChange={(value) => {
            if (isQuitAction(value)) void change(value);
          }}
        >
          <SelectTrigger size="sm" className="w-full sm:w-40" aria-label={gt`When you quit Fox`}>
            <SelectValue>{m(QUIT_ACTION_LABELS[setting.action])}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {Object.entries(QUIT_ACTION_LABELS).map(([value, label]) => (
              <SelectItem hideIndicator key={value} value={value}>
                {m(label)}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}
