import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { FOX_VIEWS, type FoxTestRequest, type FoxView } from "@t3tools/client-runtime/state/fox";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { CodeGraphInput } from "@t3tools/contracts/project";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "./lib/storage";

export type FoxMapForm = "tiles" | "list";

/** What the tab shows for a thread. Answers are never kept: each view asks for the latest one. */
interface FoxPanelSelection {
  readonly view?: FoxView;
  readonly symbol?: string;
  readonly relation?: CodeGraphInput["relation"];
  /** The module selected on the map. */
  readonly module?: string;
  readonly mapForm?: FoxMapForm;
}

interface FoxPanelStoreState {
  byThreadKey: Record<string, FoxPanelSelection>;
  /** Test runs asked for from the tab since the app started. */
  testRequests: Record<string, FoxTestRequest>;
  select: (ref: ScopedThreadRef, selection: FoxPanelSelection) => void;
  setTestRequest: (ref: ScopedThreadRef, request: FoxTestRequest | null) => void;
}

const NOTHING_SELECTED: FoxPanelSelection = {};

export const useFoxPanelStore = create<FoxPanelStoreState>()(
  persist(
    (set) => ({
      byThreadKey: {},
      testRequests: {},
      select: (ref, selection) =>
        set((state) => {
          const key = scopedThreadKey(ref);
          return {
            byThreadKey: {
              ...state.byThreadKey,
              [key]: { ...state.byThreadKey[key], ...selection },
            },
          };
        }),
      setTestRequest: (ref, request) =>
        set((state) => {
          const { [scopedThreadKey(ref)]: _previous, ...rest } = state.testRequests;
          return {
            testRequests: request === null ? rest : { ...rest, [scopedThreadKey(ref)]: request },
          };
        }),
    }),
    {
      name: "t3code:fox-panel-state:v1",
      version: 1,
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: ({ byThreadKey }) => ({ byThreadKey }),
    },
  ),
);

export function useFoxPanelSelection(ref: ScopedThreadRef) {
  const selection = useFoxPanelStore(
    (state) => state.byThreadKey[scopedThreadKey(ref)] ?? NOTHING_SELECTED,
  );
  return {
    view: FOX_VIEWS.find((view) => view === selection.view) ?? "ready",
    symbol: selection.symbol ?? "",
    relation: selection.relation === "impact" ? ("impact" as const) : ("callers" as const),
    module: selection.module ?? null,
    mapForm: selection.mapForm === "list" ? ("list" as const) : ("tiles" as const),
  };
}

const scrollPositions = new Map<string, number>();

/** Scroll offsets outlive the tab's content, which unmounts with each tab or view change. */
export const foxScrollPosition = {
  read: (ref: ScopedThreadRef, view: FoxView) =>
    scrollPositions.get(`${scopedThreadKey(ref)} ${view}`) ?? 0,
  write: (ref: ScopedThreadRef, view: FoxView, top: number) =>
    void scrollPositions.set(`${scopedThreadKey(ref)} ${view}`, top),
};
