import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { create } from "zustand";

interface AgentPeekState {
  /** The thread shown over the present page, or null. */
  readonly threadRef: ScopedThreadRef | null;
  readonly peek: (threadRef: ScopedThreadRef) => void;
  readonly close: () => void;
}

export const useAgentPeekStore = create<AgentPeekState>((set) => ({
  threadRef: null,
  peek: (threadRef) => set({ threadRef }),
  close: () => set({ threadRef: null }),
}));

let attentionThread: { readonly ref: ScopedThreadRef; readonly view: Window } | null = null;

export function watchAttentionThread(ref: ScopedThreadRef, view: Window): () => void {
  const entry = { ref, view };
  attentionThread = entry;
  return () => {
    if (attentionThread === entry) attentionThread = null;
  };
}

export function threadIsFocusedInPeek(ref: ScopedThreadRef): boolean {
  const peek = useAgentPeekStore.getState().threadRef;
  const matches = (current: ScopedThreadRef | null) =>
    current?.environmentId === ref.environmentId && current.threadId === ref.threadId;
  return (
    (document.hasFocus() && matches(peek)) ||
    (attentionThread !== null &&
      !attentionThread.view.closed &&
      attentionThread.view.document.hasFocus() &&
      matches(attentionThread.ref))
  );
}
