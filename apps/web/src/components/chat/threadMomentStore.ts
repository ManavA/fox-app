import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { create } from "zustand";

import { showStep } from "./steps/stepsStore";
import { revealThreadTimeline } from "./threadFindStore";
import type { ThreadFindMatch } from "./threadFind";

interface ThreadMoment {
  readonly threadKey: string;
  readonly entryId: string;
  readonly runId: ThreadFindMatch["runId"];
  readonly navigationId: number;
}

/** The step of a chat that "Show the moment" brings into view, until the person scrolls on. */
export const useThreadMomentStore = create<{ readonly moment: ThreadMoment | null }>(() => ({
  moment: null,
}));

let count = 0;
const clear = () => {
  useThreadMomentStore.setState({ moment: null });
  for (const name of ["wheel", "touchmove", "keydown"]) window.removeEventListener(name, clear);
};

export function showThreadMoment(
  threadRef: ScopedThreadRef,
  step: Pick<ThreadMoment, "entryId" | "runId">,
): void {
  const threadKey = scopedThreadKey(threadRef);
  clear();
  // The step bar would hold the chat at its own step.
  showStep(null);
  count += 1;
  // Below any id of find, which counts up from zero.
  useThreadMomentStore.setState({ moment: { ...step, threadKey, navigationId: -count } });
  revealThreadTimeline(threadKey);
  for (const name of ["wheel", "touchmove", "keydown"]) {
    window.addEventListener(name, clear, { passive: true });
  }
}
