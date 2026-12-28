import { advanceFoxActivity, type FoxActivity } from "@t3tools/client-runtime/state/away-threads";
import { useEffect } from "react";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { resolveStorage } from "../../lib/storage";

export const useFoxActivity = create<{ readonly activity: FoxActivity | null }>()(
  persist<{ readonly activity: FoxActivity | null }>(() => ({ activity: null }), {
    name: "t3code:fox-activity:v1",
    storage: createJSONStorage(() => resolveStorage(window.localStorage)),
  }),
);

export function useTrackFoxActivity(view: Window) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records real input and focus across Fox windows
  useEffect(() => {
    const record = (force = false) => {
      const { activity } = useFoxActivity.getState();
      const now = Date.now();
      if (activity !== null && !force && now - activity.lastUsedAt < 15_000) return;
      if (activity === null || activity.lastUsedAt < now) {
        useFoxActivity.setState({ activity: advanceFoxActivity(activity, now) });
      }
    };
    const onInput = (event: Event) => {
      if (event.isTrusted) record();
    };
    const onFocus = () => record(true);
    const onVisible = () => {
      if (view.document.visibilityState === "visible" && view.document.hasFocus()) onFocus();
    };
    onVisible();
    view.addEventListener("focus", onFocus);
    view.addEventListener("pointerdown", onInput, { capture: true, passive: true });
    view.addEventListener("keydown", onInput, true);
    view.document.addEventListener("visibilitychange", onVisible);
    return () => {
      view.removeEventListener("focus", onFocus);
      view.removeEventListener("pointerdown", onInput, true);
      view.removeEventListener("keydown", onInput, true);
      view.document.removeEventListener("visibilitychange", onVisible);
    };
  }, [view]);
}
