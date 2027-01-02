import { useLayoutEffect, useState } from "react";

import { observeResize } from "../lib/observeResize";

interface PageArea {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

let tabStrip: HTMLElement | null = null;
const listeners = new Set<() => void>();

/** The row of tabs says where it is; a page opens below it. */
export function setTabStrip(element: HTMLElement | null) {
  tabStrip = element;
  for (const listener of listeners) listener();
}

/** The place beside the sidebar and below the tabs, which stay in reach while a page is open. */
export function usePageArea(): PageArea | undefined {
  const [area, setArea] = useState<PageArea>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the sidebar and the tabs, which are laid out elsewhere
  useLayoutEffect(() => {
    const inset = document.querySelector<HTMLElement>('[data-slot="sidebar-inset"]');
    if (inset === null) return;
    const measure = () => {
      const { left, right, top, bottom } = inset.getBoundingClientRect();
      const next = {
        left,
        right,
        bottom,
        top: tabStrip?.isConnected ? tabStrip.getBoundingClientRect().bottom : top,
      };
      setArea((last) =>
        last !== undefined &&
        last.left === next.left &&
        last.right === next.right &&
        last.top === next.top &&
        last.bottom === next.bottom
          ? last
          : next,
      );
    };
    measure();
    listeners.add(measure);
    const stop = observeResize(inset, measure);
    return () => {
      listeners.delete(measure);
      stop();
    };
  }, []);
  return area;
}
