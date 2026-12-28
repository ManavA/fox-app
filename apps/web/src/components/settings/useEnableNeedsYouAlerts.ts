import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { useGT } from "gt-react";
import { useState } from "react";

import { alertMode, enableNeedsYouAlerts } from "../../alertSettings";
import { useClientSettings } from "../../hooks/useSettings";

export function useEnableNeedsYouAlerts() {
  const gt = useGT();
  const needsYou = useClientSettings((settings) => alertMode(settings, "needs-you"));
  const [permissionMessage, setPermissionMessage] = useState<string | null>(null);
  const [requesting, setRequesting] = useState(false);

  const enable = async () => {
    setPermissionMessage(null);
    if (needsYou !== "off") return;
    if (typeof Notification === "undefined" || !window.isSecureContext) {
      setPermissionMessage(
        gt`Notifications need a supported browser over HTTPS, or the desktop app. Sound only is still available.`,
      );
      return;
    }
    setRequesting(true);
    const permission = await settlePromise(() => Notification.requestPermission());
    setRequesting(false);
    if (permission._tag === "Failure") {
      setPermissionMessage(
        gt`Notifications are unavailable in this browser. Sound only is still available.`,
      );
      return;
    }
    if (permission.value !== "granted") {
      setPermissionMessage(
        gt`Allow notifications in your browser or system settings, then choose this option again. Sound only is still available.`,
      );
      return;
    }
    await enableNeedsYouAlerts();
  };

  return { needsYou, enable, requesting, permissionMessage };
}
