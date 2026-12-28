import type { TerminalProgramStatus } from "@t3tools/contracts/terminal";
import { terminalProgramStatusLabel } from "@t3tools/shared/terminalLabelsCopy";
import { useMessages } from "gt-react";
import { TerminalSquare } from "lucide-react";

import { cn } from "~/lib/utils";

export const TERMINAL_PROGRAM_COLOR_CLASS = {
  idle: "",
  working: "text-teal-600 dark:text-teal-300/90",
  blocked: "text-amber-600 dark:text-amber-300/90",
  done: "text-emerald-600 dark:text-emerald-300/90",
  error: "text-red-600 dark:text-red-300/90",
} as const satisfies Record<TerminalProgramStatus["state"], string>;

/** A terminal tab's icon, in the colour of what its program says it is doing. */
export function TerminalProgramIcon({ status }: { status: TerminalProgramStatus | undefined }) {
  const m = useMessages();
  if (!status || status.state === "idle") return <TerminalSquare className="size-3 shrink-0" />;
  return (
    <TerminalSquare
      role="img"
      aria-label={terminalProgramStatusLabel(status, m)}
      className={cn("size-3 shrink-0", TERMINAL_PROGRAM_COLOR_CLASS[status.state])}
    />
  );
}
