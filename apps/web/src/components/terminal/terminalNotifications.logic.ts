import type { TerminalSummary } from "@t3tools/contracts/terminal";

const terminalKey = (terminal: TerminalSummary) =>
  JSON.stringify([terminal.threadId, terminal.terminalId]);

/** When each terminal last finished a long command. */
export function finishedCommandTimes(
  terminals: ReadonlyArray<TerminalSummary>,
): ReadonlyMap<string, number> {
  return new Map(
    terminals.flatMap((terminal) =>
      terminal.finishedCommand
        ? [[terminalKey(terminal), terminal.finishedCommand.finishedAt] as const]
        : [],
    ),
  );
}

/** The terminals whose long command finished since `known`. The first look has none. */
export function newlyFinished(
  known: ReadonlyMap<string, number> | undefined,
  terminals: ReadonlyArray<TerminalSummary>,
): ReadonlyArray<TerminalSummary> {
  if (known === undefined) return [];
  return terminals.filter(
    (terminal) =>
      terminal.finishedCommand !== undefined &&
      terminal.finishedCommand.finishedAt > (known.get(terminalKey(terminal)) ?? 0),
  );
}
