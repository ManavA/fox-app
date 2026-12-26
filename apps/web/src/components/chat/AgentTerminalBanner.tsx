import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { SquareTerminalIcon } from "lucide-react";
import { useState } from "react";

import { useAgentTerminal } from "../../state/agentTerminal";
import { terminalEnvironment } from "../../state/terminal";
import { Button } from "../ui/button";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

/** Shown while the thread's agent runs in its own terminal session; null `threadRef` hides it. */
export function useAgentTerminalBannerItem(
  threadRef: ScopedThreadRef | null,
): ComposerBannerStackItem | null {
  const gt = useGT();
  const { returnToFox, showTerminal } = useAgentTerminal();
  const [returning, setReturning] = useState(false);
  const canReturn = useAtomValue(
    terminalEnvironment.returnThread.permissionAtom(threadRef?.environmentId ?? null),
  );
  if (threadRef === null) return null;
  return {
    id: `agent-terminal:${threadRef.threadId}`,
    variant: "info",
    icon: <SquareTerminalIcon />,
    title: gt`This conversation continues in the terminal`,
    description: gt`Claude will remember what you say there, but Fox cannot show those messages in this thread. Returning ends the terminal session and any reply still being written.`,
    actions: (
      <>
        <Button size="xs" variant="ghost" onClick={() => showTerminal(threadRef)}>
          {gt`Show terminal`}
        </Button>
        {canReturn ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={returning}
            onClick={() => {
              setReturning(true);
              void returnToFox(threadRef).finally(() => setReturning(false));
            }}
          >
            {gt`Return to Fox`}
          </Button>
        ) : null}
      </>
    ),
  };
}
