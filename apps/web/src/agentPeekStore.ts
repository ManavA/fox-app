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
