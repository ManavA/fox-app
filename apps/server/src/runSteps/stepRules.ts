export interface SnapshotLimits {
  readonly perRun: number;
  readonly perThread: number;
  readonly bytesPerThread: number;
  readonly maxAgeMs: number;
}

export const SNAPSHOT_LIMITS: SnapshotLimits = {
  perRun: 200,
  perThread: 1_000,
  bytesPerThread: 512 * 1024 * 1024,
  maxAgeMs: 14 * 24 * 60 * 60 * 1000,
};

export interface SnapshotRow {
  readonly runId: string;
  /** 0 is the start of the run. */
  readonly seq: number;
  readonly capturedAt: number;
  readonly newBytes: number;
}

/**
 * The saved snapshots of one thread to give up, given in any order. A run keeps its start and its
 * first and last step whatever the limits say.
 */
export function snapshotsToDrop<Row extends SnapshotRow>(
  rows: ReadonlyArray<Row>,
  limits: SnapshotLimits,
  now: number,
): ReadonlyArray<Row> {
  const runs = [...Map.groupBy(rows, (row) => row.runId).values()]
    .map((run) => run.toSorted((left, right) => left.seq - right.seq))
    .toSorted((left, right) => left.at(-1)!.capturedAt - right.at(-1)!.capturedAt);
  const dropped = new Set<Row>();
  const middle = (run: ReadonlyArray<Row>) => {
    const first = run[0]!.seq === 0 ? 2 : 1;
    return run.slice(first, -1).filter((row) => !dropped.has(row));
  };
  for (const run of runs) {
    if (now - run.at(-1)!.capturedAt > limits.maxAgeMs) {
      for (const row of middle(run)) dropped.add(row);
      continue;
    }
    let excess = run.length - limits.perRun;
    while (excess > 0) {
      const candidates = middle(run);
      // The older half goes first, every second one, so the gaps stay even.
      const older = candidates.slice(0, Math.max(1, Math.ceil(candidates.length / 2)));
      const thinned = older.filter((_, index) => index % 2 === 0).slice(0, excess);
      if (thinned.length === 0) break;
      for (const row of thinned) dropped.add(row);
      excess -= thinned.length;
    }
  }
  const kept = rows.filter((row) => !dropped.has(row));
  let count = kept.length;
  let bytes = kept.reduce((total, row) => total + row.newBytes, 0);
  for (const run of runs) {
    for (const row of middle(run)) {
      if (count <= limits.perThread && bytes <= limits.bytesPerThread) break;
      dropped.add(row);
      count -= 1;
      bytes -= row.newBytes;
    }
  }
  return rows.filter((row) => dropped.has(row));
}

export type CheckResult = "passed" | "failed" | "skipped";

const bounds = (count: number, results: ReadonlyMap<number, CheckResult>) => {
  let bad = count - 1;
  let good = 0;
  for (const [index, result] of results) if (result === "failed" && index < bad) bad = index;
  for (const [index, result] of results)
    if (result === "passed" && index > good && index < bad) good = index;
  return { good, bad };
};

/** The next snapshot to run the command on, out of `count` in order, or null when it is decided. */
export function nextCheck(count: number, results: ReadonlyMap<number, CheckResult>): number | null {
  const last = results.get(count - 1);
  if (last === undefined) return count - 1;
  if (last !== "failed" || count < 2) return null;
  const start = results.get(0);
  if (start === undefined) return 0;
  if (start !== "passed") return null;
  const { good, bad } = bounds(count, results);
  const center = (good + bad) / 2;
  let next: number | null = null;
  for (let index = good + 1; index < bad; index += 1) {
    if (results.has(index)) continue;
    if (next === null || Math.abs(index - center) < Math.abs(next - center)) next = index;
  }
  return next;
}

export type SearchEnd =
  | { readonly state: "found" | "unclear"; readonly good: number; readonly bad: number }
  | { readonly state: "passes_at_end" | "fails_at_start" | "unclear" };

export function firstBadStep(count: number, results: ReadonlyMap<number, CheckResult>): SearchEnd {
  const last = results.get(count - 1);
  if (last === "passed") return { state: "passes_at_end" };
  if (last !== "failed") return { state: "unclear" };
  const start = results.get(0);
  if (start === "failed") return { state: "fails_at_start" };
  if (start !== "passed") return { state: "unclear" };
  const { good, bad } = bounds(count, results);
  return { state: bad - good === 1 ? "found" : "unclear", good, bad };
}

/** The most checks a search takes when none is skipped. */
export const searchChecksAtMost = (count: number) =>
  count < 2 ? count : 2 + Math.ceil(Math.log2(count - 1));
