import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useMessages } from "gt-react";

import { describeAgentRow } from "./agentList";
import { useQuietThreadShellSelector } from "./entities";

/** What an agent asks for, when it says so. Null for an agent that only waits. */
export function useRequestText(ref: ScopedThreadRef | null): string | null {
  const m = useMessages();
  return useQuietThreadShellSelector(ref, (shell) =>
    shell?.source.pendingRuntimeRequest?.summary ? describeAgentRow(shell, m) : null,
  );
}
