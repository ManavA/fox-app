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

/** The count and the one button that Setup and Settings show for this Mac. Null elsewhere. */
export function useMacPermissionCard(environmentId: EnvironmentId) {
  const gt = useGT();
  const navigate = useNavigate();
  const status = useMacPermissions();
  const turnOn = useAtomCommand(computerControlEnvironment.turnOn);
  const help = useAtomCommand(computerControlEnvironment.requestPermission);
  const computer = useEnvironmentQuery(
    status === null ? null : computerControlEnvironment.status({ environmentId, input: {} }),
  );
  if (status === null) return null;
  const { granted, needed, next } = macPermissionCount(status);
  const approved = computer.data?.approved ?? false;
  const isReady = next === null && approved && !status.needsRestart;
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
      await turnOn({ environmentId, input: {} });
      computer.refresh();
    }
    // A no to computer control leaves the other permissions, which chats use too.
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
    detail:
      next === null && !approved
        ? gt`Computer control is still off.`
        : status.needsRestart
          ? gt`macOS gives Fox the screen after a restart.`
          : gt`Agents can then use your apps and read your folders without a question each time.`,
    action:
      next !== null
        ? { label: gt`Grant`, run: open }
        : !approved
          ? { label: gt`Turn on`, run: open }
          : status.needsRestart
            ? {
                label: gt`Restart Fox`,
                run: () =>
                  help({
                    environmentId,
                    input: { permission: "screen_recording", help: "restart" },
                  }),
              }
            : { label: gt`Show`, run: () => window.desktopBridge?.openMacPermissions?.(null) },
  };
}
