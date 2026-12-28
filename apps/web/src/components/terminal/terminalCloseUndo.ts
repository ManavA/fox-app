import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { getMessages, msg, part, plural } from "gt-react";

import { selectThreadRightPanelState, useRightPanelStore } from "../../rightPanelStore";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../../terminalUiStateStore";
import { stackedThreadToast, toastManager } from "../ui/toast";

const UNDO_MS = 10_000;

const placesOf = (threadRef: ScopedThreadRef) => ({
  drawer: selectThreadTerminalUiState(
    useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
    threadRef,
  ),
  panel: selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef),
});

function isTerminalShown(threadRef: ScopedThreadRef, terminalId: string): boolean {
  const { drawer, panel } = placesOf(threadRef);
  return (
    drawer.terminalIds.includes(terminalId) ||
    panel.surfaces.some(
      (surface) => surface.kind === "terminal" && surface.terminalIds.includes(terminalId),
    )
  );
}

/**
 * Hides terminals through `hide` and offers to bring them back. Resolves, once the offer ends, to
 * the terminals to close: those that nothing shows again by then.
 */
export async function hideTerminalsWithUndo(
  threadRef: ScopedThreadRef,
  terminalIds: readonly string[],
  hide: () => void,
  restore?: () => boolean,
): Promise<readonly string[]> {
  const before = placesOf(threadRef);
  hide();
  const ended = Promise.withResolvers<void>();
  const timer = setTimeout(ended.resolve, UNDO_MS);
  let restored = false;
  const undo = () => {
    if (restore) {
      if (!restore()) return;
      restored = true;
    } else {
      // The drawer takes in every listed terminal the panel does not hold.
      useRightPanelStore.getState().restoreTerminals(threadRef, before.panel, terminalIds);
      for (const terminalId of terminalIds) {
        useTerminalUiStateStore.getState().restoreTerminal(threadRef, before.drawer, terminalId);
      }
    }
    clearTimeout(timer);
    ended.resolve();
  };
  const m = await getMessages();
  const count = terminalIds.length;
  const toastId = toastManager.add(
    stackedThreadToast({
      type: "info",
      title: m(
        msg`${plural({ count }, { one: part`Terminal closed`, other: part`${{ count }} terminals closed` })}`,
      ),
      timeout: 0,
      actionProps: { children: m(msg("Undo")), onClick: undo },
    }),
  );
  await ended.promise;
  toastManager.close(toastId);
  if (restored) return [];
  return terminalIds.filter((terminalId) => !isTerminalShown(threadRef, terminalId));
}
