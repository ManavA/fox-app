import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MacPermissionStatus } from "@t3tools/contracts/computerControl";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { getClientSettings, updateClientSettings } from "../../hooks/useSettings";
import { computerControlEnvironment } from "../../state/computerControl";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { hasDesktopNotifications } from "../../threadNotifications";
import { toastManager } from "../ui/toast";
import { mustMoveFox } from "./computerSetup.logic";

/** Fox's own setting follows the permission that the person has just given on the card. */
function turnOnNotifications() {
  const { notificationMode } = getClientSettings();
  if (hasDesktopNotifications(notificationMode)) return;
  void updateClientSettings({
    notificationMode: notificationMode === "sound" ? "notifications-and-sound" : "notifications",
  });
}

const allowsNotifications = (status: MacPermissionStatus | null) =>
  status?.permissions.some(({ id, granted }) => id === "notifications" && granted) === true;

/** What macOS allows this Fox, kept current. Null where there is no permission card. */
export function useMacPermissions(): MacPermissionStatus | null {
  const [status, setStatus] = useState<MacPermissionStatus | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- desktop app listener: macOS answers there, and focus brings news from System Settings
  useEffect(() => {
    const bridge = window.desktopBridge;
    let disposed = false;
    let hadNotifications = true;
    const show = (next: MacPermissionStatus | null) => {
      if (disposed) return;
      const has = allowsNotifications(next);
      if (has && !hadNotifications) turnOnNotifications();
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
  }, []);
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

/** Turns computer control on for this computer. The page with the button says what agents can do. */
export function useTurnOnComputerControlHere() {
  const turnOn = useAtomCommand(computerControlEnvironment.turnOn);
  return async (environmentId: EnvironmentId) => {
    await window.desktopBridge?.allowComputerControl?.();
    return turnOn({ environmentId, input: {} });
  };
}

/** The count and the one button that Setup and Settings show for this Mac. Null elsewhere. */
export function useMacPermissionCard(environmentId: EnvironmentId) {
  const gt = useGT();
  const navigate = useNavigate();
  const status = useMacPermissions();
  const turnOn = useTurnOnComputerControlHere();
  const computer = useEnvironmentQuery(
    status === null ? null : computerControlEnvironment.status({ environmentId, input: {} }),
  );
  if (status === null) return null;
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
      const isOn = await turnOn(environmentId).then(
        (result) => result._tag === "Success" && result.value.approved,
        () => false,
      );
      computer.refresh();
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
    if (next !== null) await window.desktopBridge?.openMacPermissions?.(next);
  };
  return {
    isReady,
    label:
      granted === 0
        ? gt`None granted yet`
        : next === null
          ? gt`All ${{ count: needed }} granted`
          : gt`${{ count: granted }} of ${{ total: needed }} granted`,
    detail: !approved
      ? gt`Agents in threads with Full access can then see this screen and use your apps, without asking for each step. You can stop them at any time, and turn this off in Settings.`
      : isReady && status.needsRestart
        ? gt`Agents can use your apps now. Your own screenshots in Fox work after its next start.`
        : gt`Agents can then use your apps and read your folders without a question each time.`,
    action: !approved
      ? { label: gt`Turn on computer control`, run: open }
      : next !== null
        ? { label: gt`Grant`, run: open }
        : { label: gt`Show`, run: () => window.desktopBridge?.openMacPermissions?.(null) },
  };
}
