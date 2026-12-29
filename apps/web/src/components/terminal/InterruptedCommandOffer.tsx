import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT, Var } from "gt-react";
import { XIcon } from "lucide-react";

import { terminalEnvironment } from "../../state/terminal";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";

/** Fox never repeats a command by itself. The server drops the offer once the person types. */
export function InterruptedCommandOffer({
  threadRef,
  terminalId,
  command,
  onDone,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly terminalId: string;
  readonly command: string;
  readonly onDone: () => void;
}) {
  const gt = useGT();
  const answer = useAtomCommand(terminalEnvironment.interruptedCommand, "interrupted command");
  const respond = (action: "run" | "dismiss") => {
    onDone();
    void answer({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, terminalId, action },
    });
  };
  return (
    <div className="flex shrink-0 items-center gap-2 border-b px-2 py-1 text-xs">
      <span className="min-w-0 truncate text-muted-foreground" role="status">
        <T>
          <code className="text-foreground">
            <Var>{command}</Var>
          </code>{" "}
          was running
        </T>
      </span>
      <Button size="xs" variant="ghost" onClick={() => respond("run")}>
        <T>Run again</T>
      </Button>
      <Button
        size="icon-xs"
        variant="ghost-muted"
        className="ms-auto"
        aria-label={gt`Dismiss`}
        onClick={() => respond("dismiss")}
      >
        <XIcon />
      </Button>
    </div>
  );
}
