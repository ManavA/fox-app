import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2PendingBackgroundTask } from "@t3tools/contracts/orchestrationV2";
import { workersAskingThere } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";

import { linkedThreadSurface } from "../linkedThreadSurface";
import {
  openPanelInPlace,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "../rightPanelStore";
import { readThreadShell } from "../state/entities";
import { readEnvironment } from "../state/environments";
import { isThreadPoppedOut } from "../threadPopoutStore";
import { isElementOfAnyWindow } from "./ownerWindow";

type Tasks = ReadonlyArray<OrchestrationV2PendingBackgroundTask>;

/** The workers whose card shows beside the chat. One on a connected computer is answered there. */
const cardsBeside = (ref: ScopedThreadRef, tasks: Tasks) =>
  isThreadPoppedOut(ref)
    ? []
    : workersAskingThere(tasks)
        .filter(
          ({ environmentId }) => readEnvironment(environmentId)?.connection.phase !== "connected",
        )
        .map(({ environmentId, threadId, label, title }) => ({
          viaEnvironmentId: ref.environmentId,
          environmentId,
          threadId,
          label,
          title,
        }));

const isTypingBeside = (element: Element | null) =>
  isElementOfAnyWindow(element) &&
  element.matches('input, textarea, [contenteditable]:not([contenteditable="false"])') &&
  element.closest("[data-preview-panel-mode]") !== null;

/**
 * Brings the card of a worker that waits on another computer to the front of the chat's panel. A
 * card in front that still waits stays there, and so does whatever the person types in.
 */
export function revealAskingWorker(ref: ScopedThreadRef, tasks: Tasks): void {
  const cards = cardsBeside(ref, tasks);
  const [first] = cards;
  const panels = useRightPanelStore.getState();
  const { isOpen, activeSurfaceId } = selectThreadRightPanelState(panels.byThreadKey, ref);
  if (
    first === undefined ||
    (isOpen && cards.some((card) => linkedThreadSurface(card).id === activeSurfaceId))
  )
    return;
  panels.openLinkedThread(ref, first, isTypingBeside(document.activeElement) ? "behind" : "front");
}

/** The person chose the chat because it needs them, so the card opens even if they closed it before. */
export function openAskingWorker(
  ref: ScopedThreadRef,
  tasks: Tasks = readThreadShell(ref)?.pendingBackgroundTasks ?? [],
): void {
  const [first] = cardsBeside(ref, tasks);
  if (first !== undefined) {
    openPanelInPlace(() => useRightPanelStore.getState().openLinkedThread(ref, first));
  }
}
