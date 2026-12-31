import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { create } from "zustand";

/** A race asked for in the search field; the chat's message field offers it. */
export const useRaceRequest = create<{
  readonly request: { readonly threadId: ThreadId; readonly agents: number } | null;
}>(() => ({ request: null }));

export const clearRaceRequest = () => useRaceRequest.setState({ request: null });
