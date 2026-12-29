export type RunOutcome = "passed" | "failed" | "unavailable";

export interface RunPair {
  readonly baseline: RunOutcome;
  readonly candidate: RunOutcome;
}

/** What is known about one task, in the order in which it was found out. */
export interface TaskRecord {
  readonly id: string;
  /** One run without the change. It only sorts the tasks and never counts as a result. */
  readonly alone?: RunOutcome;
  /** A task that failed alone: a new run without the change and one with it. */
  readonly pair?: RunPair;
  /** A task that worked alone: one run with the change. */
  readonly kept?: RunOutcome;
  /** A second look at a task that worked alone and failed with the change. */
  readonly repeat?: RunPair;
}

export type TrialStep =
  | { readonly kind: "alone" | "pair" | "kept" | "repeat"; readonly id: string }
  | { readonly kind: "done"; readonly verdict: TrialVerdict };
export type TrialVerdict = "helped" | "harmed" | "unclear";

export const RUNS_PER_TRIAL = 40;
export const MIN_TASKS = 8;
const WORKING_TASKS = 4;
const PAIRS_WITHOUT_WIN = 4;
const WIN = 1.9;
const LOSS = 0.1;
const PROOF = 13;

export const runsOf = ({ alone, pair, kept, repeat }: TaskRecord) =>
  Number(alone !== undefined) + (pair ? 2 : 0) + Number(kept !== undefined) + (repeat ? 2 : 0);

export function countPairs(records: ReadonlyArray<TaskRecord>) {
  const pairs = records.flatMap(({ pair }) =>
    pair && pair.baseline !== "unavailable" && pair.candidate !== "unavailable" ? [pair] : [],
  );
  const passed = (side: keyof RunPair) => pairs.filter((pair) => pair[side] === "passed").length;
  return { total: pairs.length, baseline: passed("baseline"), candidate: passed("candidate") };
}

/**
 * A bet that a useless change cannot win. A task solved only with the change multiplies the stake by
 * 1.9, a task solved only without it by 0.1. If the change does nothing, both are equally likely, so
 * the stake does not grow on average, however often Fox looks. Four wins without a loss reach 13, or
 * eight with one. Within 40 runs a useless change gets there in under 3 of 100 simulated tests.
 */
export function nextTrialStep(
  records: ReadonlyArray<TaskRecord>,
  runs = RUNS_PER_TRIAL,
): TrialStep {
  const done = (verdict: TrialVerdict): TrialStep => ({ kind: "done", verdict });
  let evidence = 1;
  let against = 1;
  let pairs = 0;
  let wins = 0;
  for (const { pair, repeat } of records) {
    if (repeat?.baseline === "passed" && repeat.candidate === "failed") return done("harmed");
    if (!pair || pair.baseline === "unavailable" || pair.candidate === "unavailable") continue;
    pairs++;
    if (pair.baseline === pair.candidate) continue;
    const won = pair.candidate === "passed";
    if (won) wins++;
    evidence *= won ? WIN : LOSS;
    against *= won ? LOSS : WIN;
  }
  if (against >= PROOF) return done("harmed");

  const left = runs - records.reduce((sum, record) => sum + runsOf(record), 0);
  const suspect = records.find(({ kept, repeat }) => kept === "failed" && !repeat);
  if (suspect) return left >= 2 ? { kind: "repeat", id: suspect.id } : done("unclear");
  const checked = records.filter(({ kept }) => kept !== undefined).length;
  const working =
    checked < WORKING_TASKS
      ? records.find(({ alone, kept }) => alone === "passed" && kept === undefined)
      : undefined;
  if (working && left >= 1) return { kind: "kept", id: working.id };
  if (evidence >= PROOF) return done("helped");

  if (pairs >= PAIRS_WITHOUT_WIN && wins === 0) return done("unclear");
  const failed = records.filter(({ alone, pair }) => alone === "failed" && !pair);
  const unknown = records.filter(({ alone }) => alone === undefined);
  const known = Math.min(failed.length, Math.floor(left / 2));
  const possible = known + Math.min(unknown.length, Math.floor((left - known * 2) / 3));
  // The sandbox or the agent does not work here, so more runs would tell nothing.
  const blocked = records.filter(({ alone }) => alone === "unavailable").length;
  if (blocked >= 3 && records.every(({ alone }) => alone !== "passed" && alone !== "failed")) {
    return done("unclear");
  }
  if (possible === 0 || evidence * WIN ** possible < PROOF) return done("unclear");
  return failed[0] ? { kind: "pair", id: failed[0].id } : { kind: "alone", id: unknown[0]!.id };
}
