import { useEffect } from "react";
import { toastManager } from "../ui/toast";

export function OlderFoxNotice() {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Wait for the desktop process to finish checking for older copies and closing setup.
  useEffect(() => {
    const bridge = window.desktopBridge;
    if (!bridge?.readOlderFoxNotice || bridge.getLocalEnvironmentEnabled?.() === false) return;
    let active = true;
    let timer: number;
    const check = async () => {
      const notice = await bridge.readOlderFoxNotice?.().catch(() => undefined);
      if (!active || notice === undefined) return;
      if (notice.status === "pending") {
        timer = window.setTimeout(() => void check(), 1_000);
      } else if (notice.status === "ready") {
        const id = toastManager.add({
          title: notice.title,
          description: notice.description,
          timeout: 0,
          actionProps: {
            children: notice.actionLabel,
            onClick: () => {
              toastManager.close(id);
              void bridge.revealOlderFoxCopies?.().catch(() => undefined);
            },
          },
          data: { actionLayout: "stacked-end" },
        });
        void bridge.markOlderFoxNoticeShown?.().catch(() => undefined);
      }
    };
    timer = window.setTimeout(() => void check(), 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, []);

  return null;
}
