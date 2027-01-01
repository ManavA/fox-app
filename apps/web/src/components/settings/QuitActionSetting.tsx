import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DesktopQuitAction, DesktopQuitSetting } from "@t3tools/contracts/ipc";
import { msg, T, useGT, useMessages } from "gt-react";
import { useEffect, useState } from "react";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { localEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const QUIT_ACTION_LABELS = {
  ask: msg("Ask"),
  keep: msg("Keep working"),
  stop: msg("Stop everything"),
} as const satisfies Record<DesktopQuitAction, string>;

const isQuitAction = (value: unknown): value is DesktopQuitAction =>
  typeof value === "string" && Object.hasOwn(QUIT_ACTION_LABELS, value);

export function QuitActionSetting({
  setupEnvironmentId,
}: {
  readonly setupEnvironmentId?: EnvironmentId | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const searchableSetting = useSearchableSetting();
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const [saving, setSaving] = useState(false);
  const [setting, setSetting] = useState<DesktopQuitSetting | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the desktop app what it does when it quits
  useEffect(() => {
    const bridge = window.desktopBridge;
    if (!bridge?.getQuitSetting || !bridge.setQuitAction) return;
    let closed = false;
    void bridge
      .getQuitSetting()
      .then((value) => {
        if (!closed) setSetting(value);
      })
      .catch(() => undefined);
    return () => {
      closed = true;
    };
  }, []);
  const setQuitAction = window.desktopBridge?.setQuitAction;
  if (!setting?.supported || !setQuitAction) return null;

  const save = async (action: DesktopQuitAction) => {
    let terminalSettingFailed = false;
    if (action === "keep") {
      const environmentId = setupEnvironmentId ?? appAtomRegistry.get(localEnvironmentIdAtom);
      const config = appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId));
      if (
        environmentId !== null &&
        config?.environment.capabilities?.terminalHost === "available" &&
        !config.settings.terminalHost
      ) {
        const result = await updateSettings({
          environmentId,
          input: { patch: { terminalHost: true } },
        });
        terminalSettingFailed = result._tag !== "Success";
      }
    }
    await setQuitAction(action);
    setSetting({ ...setting, action });
    if (terminalSettingFailed) {
      toastManager.add({
        type: "warning",
        title: gt`Fox will keep running after you quit`,
        description: gt`Fox could not enable shell recovery through server restarts.`,
      });
    }
  };
  const change = (action: DesktopQuitAction) => {
    setSaving(true);
    return save(action)
      .catch(() => toastManager.add({ type: "error", title: gt`Could not save how Fox quits` }))
      .finally(() => setSaving(false));
  };

  const title = gt`Keep my work running when I quit Fox`;
  if (setupEnvironmentId !== undefined) {
    return (
      <div className="mt-4 flex items-center justify-between gap-3 rounded-lg border p-3">
        <div className="space-y-1">
          <div className="text-sm font-medium">{title}</div>
          <p className="text-xs text-muted-foreground">
            <T>Choose this before opening terminals you want to keep.</T>
          </p>
        </div>
        <Switch
          aria-label={title}
          checked={setting.action === "keep"}
          disabled={saving}
          onCheckedChange={(checked) => void change(checked ? "keep" : "stop")}
        />
      </div>
    );
  }

  return (
    <SettingsRow
      {...searchableSetting("quit-action")}
      title={title}
      description={gt`Agents and terminals can go on in the background while Fox is closed. They cannot control this computer then.`}
      status={
        setting.background ? (
          <T>The background service runs now. Your choice applies when you quit.</T>
        ) : null
      }
      control={
        <Select
          disabled={saving}
          value={setting.action}
          onValueChange={(value) => {
            if (isQuitAction(value)) void change(value);
          }}
        >
          <SelectTrigger size="sm" className="w-full sm:w-40" aria-label={title}>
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
