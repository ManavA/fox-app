import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2PendingBackgroundTask } from "@t3tools/contracts/orchestrationV2";
import { workersAskingThere } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { useEffect, useEffectEvent } from "react";

import { revealAskingWorker } from "../lib/askingWorker";

/**
 * Shows the card of a worker that waits on another computer when the chat opens and when the
 * waiting workers change. A card the person closed stays closed until then. Returns whether one waits.
 */
export function useAskingWorkerPanel(
  threadRef: ScopedThreadRef | null,
  tasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>,
): boolean {
  const waits = workersAskingThere(tasks).map(
    ({ environmentId, threadId, since }) => `${environmentId} ${threadId} ${since}`,
  );
  const key =
    threadRef === null || waits.length === 0
      ? null
      : [scopedThreadKey(threadRef), ...waits].join("\n");
  const reveal = useEffectEvent(() => {
    if (threadRef !== null) revealAskingWorker(threadRef, tasks);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a worker's request, pushed by the server, opens its card in the right panel store
  useEffect(() => {
    if (key !== null) reveal();
  }, [key]);
  return waits.length > 0;
}
