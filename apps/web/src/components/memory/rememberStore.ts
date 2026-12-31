import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { create } from "zustand";

import { noteText } from "./noteText";

interface RememberRequest {
  readonly text: string;
  readonly project: ScopedProjectRef;
}

export const useRememberRequest = create<{ readonly request: RememberRequest | null }>(() => ({
  request: null,
}));

export const askToRemember = (project: ScopedProjectRef, message: string) =>
  useRememberRequest.setState({ request: { project, text: noteText(message) } });

export const finishRemembering = () => useRememberRequest.setState({ request: null });
