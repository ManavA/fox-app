import { advanceFoxActivity, type FoxActivity } from "@t3tools/client-runtime/state/away-threads";
import { useEffect } from "react";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { resolveStorage } from "../../lib/storage";

const ACTIVITY_KEY = "t3code:fox-activity:v1";

export const useFoxActivity = create<{ readonly activity: FoxActivity | null }>()(
  persist<{ readonly activity: FoxActivity | null }>(() => ({ activity: null }), {
    name: ACTIVITY_KEY,
    merge: (stored, current) => {
      const activity = (stored as Partial<typeof current> | undefined)?.activity;
      return activity != null && activity.lastUsedAt > (current.activity?.lastUsedAt ?? -Infinity)
        ? { activity }
        : current;
    },
    storage: createJSONStorage(() => resolveStorage(window.localStorage)),
  }),
);

export function useTrackFoxActivity(view: Window) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records real input and focus across Fox windows
  useEffect(() => {
    const record = (force = false) => {
      const now = Date.now();
      const local = useFoxActivity.getState().activity;
      if (local !== null && !force && now - local.lastUsedAt < 15_000) return;
      // A focus event can arrive before this window receives the storage event.
      void useFoxActivity.persist.rehydrate();
      const { activity } = useFoxActivity.getState();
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
    const onStorage = (event: StorageEvent) => {
      if (event.key === ACTIVITY_KEY) void useFoxActivity.persist.rehydrate();
    };
    onVisible();
    view.addEventListener("storage", onStorage);
    view.addEventListener("focus", onFocus);
    view.addEventListener("pointerdown", onInput, { capture: true, passive: true });
    view.addEventListener("keydown", onInput, true);
    view.document.addEventListener("visibilitychange", onVisible);
    return () => {
      view.removeEventListener("storage", onStorage);
      view.removeEventListener("focus", onFocus);
      view.removeEventListener("pointerdown", onInput, true);
      view.removeEventListener("keydown", onInput, true);
      view.document.removeEventListener("visibilitychange", onVisible);
    };
  }, [view]);
}
