import { useEffect } from "react";
import { isElementOfAnyWindow, useOwnerWindow } from "~/lib/ownerWindow";

const trackers = new WeakMap<
  Document,
  { users: number; dispose: () => void; focused: () => Element | null }
>();

export function isTooltipTabFocus(target: Element): boolean {
  return trackers.get(target.ownerDocument)?.focused() === target;
}

export function useTooltipTabFocus() {
  const { document } = useOwnerWindow();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens to input in the window that owns the tooltip
  useEffect(() => {
    const current = trackers.get(document);
    if (current) {
      current.users += 1;
      return () => {
        if (--current.users === 0) current.dispose();
      };
    }
    let tabPending = false;
    let focused: Element | null = null;
    const listen = new AbortController();
    const options = { capture: true, signal: listen.signal };
    document.addEventListener(
      "keydown",
      (event) => {
        tabPending = event.key === "Tab";
      },
      options,
    );
    document.addEventListener(
      "keyup",
      (event) => {
        if (event.key === "Tab") tabPending = false;
      },
      options,
    );
    document.addEventListener(
      "pointerdown",
      () => {
        tabPending = false;
      },
      options,
    );
    document.addEventListener(
      "focusin",
      (event) => {
        focused = tabPending && isElementOfAnyWindow(event.target) ? event.target : null;
        tabPending = false;
      },
      options,
    );
    const tracker = {
      users: 1,
      dispose: () => {
        listen.abort();
        trackers.delete(document);
      },
      focused: () => focused,
    };
    trackers.set(document, tracker);
    return () => {
      if (--tracker.users === 0) tracker.dispose();
    };
  }, [document]);
}
