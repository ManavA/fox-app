import type { TerminalNotice, TerminalSummary } from "@t3tools/contracts/terminal";

const terminalKey = (terminal: TerminalSummary) =>
  JSON.stringify([terminal.threadId, terminal.terminalId]);

interface TerminalEventTimes {
  readonly finishedAt: number;
  readonly noticeAt: number;
}

const NO_EVENTS: TerminalEventTimes = { finishedAt: 0, noticeAt: 0 };

/** When each terminal last finished a long command, and when its program last asked for attention. */
export function terminalEventTimes(
  terminals: ReadonlyArray<TerminalSummary>,
): ReadonlyMap<string, TerminalEventTimes> {
  return new Map(
    terminals.map((terminal) => [
      terminalKey(terminal),
      {
        finishedAt: terminal.finishedCommand?.finishedAt ?? 0,
        noticeAt: terminal.notice?.at ?? 0,
      },
    ]),
  );
}

export type TerminalAlert =
  | {
      readonly terminal: TerminalSummary;
      readonly kind: "command";
      readonly command: NonNullable<TerminalSummary["finishedCommand"]>;
    }
  | {
      readonly terminal: TerminalSummary;
      readonly kind: "notice";
      readonly notice: TerminalNotice;
    };

/** What happened since `known`, at most one alert for each terminal. The first look has none. */
export function newTerminalAlerts(
  known: ReadonlyMap<string, TerminalEventTimes> | undefined,
  terminals: ReadonlyArray<TerminalSummary>,
): ReadonlyArray<TerminalAlert> {
  if (known === undefined) return [];
  return terminals.flatMap((terminal): ReadonlyArray<TerminalAlert> => {
    const before = known.get(terminalKey(terminal)) ?? NO_EVENTS;
    const { finishedCommand: command, notice } = terminal;
    if (command !== undefined && command.finishedAt > before.finishedAt) {
      return [{ terminal, kind: "command", command }];
    }
    return notice !== undefined && notice.at > before.noticeAt
      ? [{ terminal, kind: "notice", notice }]
      : [];
  });
}
