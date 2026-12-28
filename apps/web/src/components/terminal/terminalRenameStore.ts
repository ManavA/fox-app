import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { create } from "zustand";

/** The terminal whose name is a text field at the moment. */
export const useTerminalRenameStore = create<{ readonly key: string | null }>(() => ({
  key: null,
}));

export const terminalRenameKey = (threadRef: ScopedThreadRef, terminalId: string) =>
  JSON.stringify([scopedThreadKey(threadRef), terminalId]);

export function startTerminalRename(threadRef: ScopedThreadRef, terminalId: string): void {
  useTerminalRenameStore.setState({ key: terminalRenameKey(threadRef, terminalId) });
}

export function endTerminalRename(): void {
  useTerminalRenameStore.setState({ key: null });
}
