import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MacPermissionId, MacPermissionStatus } from "@t3tools/contracts/computerControl";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { enableNeedsYouAlerts } from "../../alertSettings";
import { markMacPermissionsSeen } from "../../onboarding/firstRun";
import { computerControlEnvironment } from "../../state/computerControl";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { toastManager } from "../ui/toast";
import { mustMoveFox } from "./computerSetup.logic";

const allowsNotifications = (status: MacPermissionStatus | null) =>
  status?.permissions.some(({ id, granted }) => id === "notifications" && granted) === true;

/** What macOS allows this Fox, kept current. Null where there is no permission card. */
export function useMacPermissions(enabled = true): MacPermissionStatus | null {
  const [status, setStatus] = useState<MacPermissionStatus | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- desktop app listener: macOS answers there, and focus brings news from System Settings
  useEffect(() => {
    if (!enabled) return;
    const bridge = window.desktopBridge;
    let disposed = false;
    let hadNotifications = true;
    const show = (next: MacPermissionStatus | null) => {
      if (disposed) return;
      const has = allowsNotifications(next);
      if (has && !hadNotifications) void enableNeedsYouAlerts();
      hadNotifications = has;
      setStatus(next);
    };
    const read = () =>
      void bridge
        ?.readMacPermissions?.()
        .then(show)
        .catch(() => undefined);
    read();
    const stop = bridge?.onMacPermissionsChanged?.(show);
    window.addEventListener("focus", read);
    return () => {
      disposed = true;
      stop?.();
      window.removeEventListener("focus", read);
    };
  }, [enabled]);
  return status;
}

export function macPermissionCount({ permissions }: MacPermissionStatus) {
  const needed = permissions.filter(({ optional }) => !optional);
  const missing = needed.find(({ granted }) => !granted) ?? null;
  return {
    granted: needed.filter(({ granted }) => granted).length,
    needed: needed.length,
    /** Where the card starts. */
    next: missing?.id ?? null,
  };
}

export async function openMacPermissionCard(start: MacPermissionId | null) {
  if (await window.desktopBridge?.openMacPermissions?.(start)) markMacPermissionsSeen();
}

/** Turns computer control on for this computer. The page with the button says what agents can do. */
export function useTurnOnComputerControlHere() {
  const gt = useGT();
  const turnOn = useAtomCommand(computerControlEnvironment.turnOn);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings);
  return async (environmentId: EnvironmentId) => {
    await window.desktopBridge?.allowComputerControl?.();
    const result = await turnOn({ environmentId, input: {} });
    if (
      result._tag === "Success" &&
      result.value.availability === "no-desktop-app" &&
      (await readServiceRuns())
    ) {
      // The desktop app reads the setting and ends the service when nothing runs in it.
      const saved = await updateSettings({
        environmentId,
        input: { patch: { enableComputerControl: true } },
      });
      if (saved._tag === "Failure") return saved;
      toastManager.add({
        type: "info",
        title: gt`Computer control starts once no agent or terminal is running`,
      });
    }
    return result;
  };
}

const readServiceRuns = async () =>
  (await window.desktopBridge?.getQuitSetting?.().catch(() => null))?.background === true;

/** Whether this app uses the background service, where agents cannot control the computer yet. */
export function useServiceRuns(enabled: boolean) {
  const [runs, setRuns] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the desktop app, which moves off the service while the page is open
  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    void readServiceRuns().then((next) => {
      if (!disposed) setRuns(next);
    });
    return () => {
      disposed = true;
    };
  }, [enabled]);
  return enabled && runs;
}

/** The count and the one button that Setup and Settings show for this Mac. Null elsewhere. */
export function useMacPermissionCard(environmentId: EnvironmentId | null) {
  const gt = useGT();
  const navigate = useNavigate();
  const status = useMacPermissions(environmentId !== null);
  const turnOn = useTurnOnComputerControlHere();
  const computer = useEnvironmentQuery(
    status === null || environmentId === null
      ? null
      : computerControlEnvironment.status({ environmentId, input: {} }),
  );
  if (status === null || environmentId === null) return null;
  const { granted, needed, next } = macPermissionCount(status);
  const approved = computer.data?.approved ?? false;
  const isReady = next === null && approved;
  const open = async () => {
    // macOS forgets what a Fox outside Applications may do, so that page moves Fox first.
    const place = await window.desktopBridge?.readComputerSetup?.().catch(() => null);
    if (mustMoveFox(place ?? null)) {
      await navigate({
        to: "/setup/computer",
        search: { machine: environmentId, from: "welcome" },
      });
      return;
    }
    if (!approved) {
      const result = await turnOn(environmentId).catch(() => null);
      const isOn = result?._tag === "Success" && result.value.approved;
      computer.refresh();
      if (
        result?._tag === "Success" &&
        result.value.availability === "no-desktop-app" &&
        (await readServiceRuns())
      )
        return;
      // A card full of permissions would hide that agents still cannot use them.
      if (!isOn) {
        toastManager.add({
          type: "error",
          title: gt`Couldn’t turn on computer control`,
          description: gt`Try again.`,
        });
        return;
      }
    }
    await openMacPermissionCard(next);
  };
  return {
    status,
    isReady,
    label:
      granted === 0
        ? gt`None granted yet`
        : next === null
          ? gt`All ${{ count: needed }} granted`
          : gt`${{ count: granted }} of ${{ total: needed }} granted`,
    detail: !approved
      ? gt`Agents in chats with Full access can then see this screen and use your apps, without asking for each step. You can stop them at any time, and turn this off in Settings.`
      : isReady && status.needsRestart
        ? gt`Agents can use your apps now. Your own screenshots in Fox work after its next start.`
        : gt`Agents can then use your apps and read your folders without a question each time.`,
    action: !approved
      ? { label: gt`Turn on computer control`, run: open }
      : next !== null
        ? { label: gt`Grant`, run: open }
        : { label: gt`Show`, run: () => openMacPermissionCard(null) },
  };
}
