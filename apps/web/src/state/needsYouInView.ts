import { createStore } from "zustand/vanilla";

import { observeIntersection } from "../lib/observeIntersection";

/** Whether the "Needs you" section of the sidebar is on screen, so its count need not be repeated. */
export const needsYouInView = createStore<boolean>(() => false);

export function trackNeedsYouSection(heading: HTMLElement | null) {
  if (heading === null) return;
  const stop = observeIntersection(heading, (entry) =>
    needsYouInView.setState(entry.isIntersecting, true),
  );
  return () => {
    stop();
    needsYouInView.setState(false, true);
  };
}
