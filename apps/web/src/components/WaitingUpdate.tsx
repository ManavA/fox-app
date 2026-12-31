import { updateNowQuestion, waitingUpdateText } from "@t3tools/client-runtime/waiting-update";
import type { RunningWork } from "@t3tools/contracts/desktopBootstrap";
import type { DesktopBridge } from "@t3tools/contracts/ipc";
import { getLocale, getMessages, msg, useLocale, useMessages } from "gt-react";

import { requestConfirmDialog } from "~/confirmDialog";
import { useNowMinute } from "~/hooks/useNowMinute";

type WaitingWork = Parameters<typeof waitingUpdateText>[0];

export async function confirmUpdateNow(blockers: ReadonlyArray<RunningWork>): Promise<boolean> {
  const m = await getMessages();
  const confirmed = await requestConfirmDialog(updateNowQuestion(blockers, getLocale(), m), {
    confirmLabel: m(msg("Update now")),
  });
  return confirmed === true;
}

export async function switchDesktopNow(
  bridge: Pick<DesktopBridge, "switchNow">,
  blockers: ReadonlyArray<RunningWork>,
): Promise<void> {
  if (await confirmUpdateNow(blockers)) await bridge.switchNow?.();
}

export function WaitingUpdateText({ waiting }: { readonly waiting: WaitingWork }) {
  const messages = useMessages();
  const locale = useLocale();
  const now = Date.parse(`${useNowMinute()}:00Z`);
  return (
    <span className="text-xs text-muted-foreground">
      {waitingUpdateText(waiting, locale, messages, now)}
    </span>
  );
}
