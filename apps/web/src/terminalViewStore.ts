import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { create } from "zustand";

/** Threads drawn as a full terminal transcript until the app reloads. */
export const useTerminalViewStore = create<{ readonly threadKeys: ReadonlySet<string> }>(() => ({
  threadKeys: new Set(),
}));

export function toggleTerminalView(threadRef: ScopedThreadRef): void {
  useTerminalViewStore.setState(({ threadKeys }) => {
    const key = scopedThreadKey(threadRef);
    const next = new Set(threadKeys);
    if (!next.delete(key)) next.add(key);
    return { threadKeys: next };
  });
}

export function useTerminalView(threadRef: ScopedThreadRef | null): boolean {
  return useTerminalViewStore(
    ({ threadKeys }) => threadRef !== null && threadKeys.has(scopedThreadKey(threadRef)),
  );
}
