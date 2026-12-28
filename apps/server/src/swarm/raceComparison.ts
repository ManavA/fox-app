interface RaceComparisonRow {
  readonly workerId: string;
  readonly checks: "passed" | "failed" | "none" | "unavailable";
  readonly callers: number | null;
  readonly files: number;
  readonly lines: number;
}

export function suggestRaceWinner(rows: ReadonlyArray<RaceComparisonRow>) {
  if (rows.length < 2) return null;
  const passing = rows.filter(({ checks }) => checks === "passed");
  const byChecks = passing.length === 0 ? rows : passing;
  if (byChecks.length === 1) {
    return { workerId: byChecks[0]!.workerId, reason: "checks-passed" } as const;
  }

  const leastCallers = Math.min(...byChecks.map(({ callers }) => callers ?? Infinity));
  const byCallers = byChecks.some(({ callers }) => callers === null)
    ? byChecks
    : byChecks.filter(({ callers }) => callers === leastCallers);
  if (byCallers.length === 1) {
    return { workerId: byCallers[0]!.workerId, reason: "fewer-callers" } as const;
  }

  const bySize = byCallers.toSorted(
    (left, right) => left.lines - right.lines || left.files - right.files,
  );
  const [first, second] = bySize;
  if (!first || !second || (first.lines === second.lines && first.files === second.files)) {
    return null;
  }
  return { workerId: first.workerId, reason: "smallest-change" } as const;
}
