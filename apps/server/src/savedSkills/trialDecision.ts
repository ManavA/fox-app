import type { SkillTrialProblem } from "@t3tools/contracts/savedSkills";

export type RunOutcome = "passed" | "failed" | "unavailable";

/** Why a run gave no result, or that its time limit ended it. */
export interface RunNote {
  readonly run: "alone" | "kept" | "baseline" | "candidate";
  readonly reason: SkillTrialProblem;
  readonly detail?: string;
}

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
  readonly notes?: ReadonlyArray<RunNote>;
}

export type TrialStep =
  | { readonly kind: "alone" | "pair" | "kept" | "repeat"; readonly id: string }
  | { readonly kind: "done"; readonly verdict: TrialVerdict; readonly why?: TrialEnd };
/** Why a test ended without an answer. */
export type TrialEnd = "too-easy" | "blocked" | "no-gain" | "out-of-reach";
export type TrialVerdict = "helped" | "harmed" | "unclear";

export const RUNS_PER_TRIAL = 40;
export const MIN_TASKS = 8;
const WORKING_TASKS = 4;
const PAIRS_WITHOUT_WIN = 4;
const EASY_TASKS = 4;
const BLOCKED_RUNS = 3;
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
 * A bet that a useless change cannot win: a win and a loss are then equally likely, and x1.9 or x0.1
 * do not grow the stake on average. 4-0 or 8-1 reach 13, for a useless change in under 3 of 100
 * simulated tests. `records` go from the easiest task to the hardest.
 */
export function nextTrialStep(
  records: ReadonlyArray<TaskRecord>,
  runs = RUNS_PER_TRIAL,
): TrialStep {
  const unclear = (why: TrialEnd): TrialStep => ({ kind: "done", verdict: "unclear", why });
  let evidence = 1;
  let against = 1;
  let pairs = 0;
  let wins = 0;
  let unsolved = 0;
  for (const { pair, repeat } of records) {
    if (repeat?.baseline === "passed" && repeat.candidate === "failed") {
      return { kind: "done", verdict: "harmed" };
    }
    if (!pair || pair.baseline === "unavailable" || pair.candidate === "unavailable") continue;
    pairs++;
    if (pair.baseline === pair.candidate) {
      if (pair.baseline === "failed") unsolved++;
      continue;
    }
    const won = pair.candidate === "passed";
    if (won) wins++;
    evidence *= won ? WIN : LOSS;
    against *= won ? LOSS : WIN;
  }
  if (against >= PROOF) return { kind: "done", verdict: "harmed" };

  const left = runs - records.reduce((sum, record) => sum + runsOf(record), 0);
  if (evidence >= PROOF) {
    // The change helps. Now see whether it breaks what already works.
    const suspect = records.find(({ kept, repeat }) => kept === "failed" && !repeat);
    if (suspect) return left >= 2 ? { kind: "repeat", id: suspect.id } : unclear("out-of-reach");
    const checked = records.filter(({ kept }) => kept !== undefined).length;
    const working = records.find(({ alone, kept }) => alone === "passed" && kept === undefined);
    return working && checked < WORKING_TASKS && left >= 1
      ? { kind: "kept", id: working.id }
      : { kind: "done", verdict: "helped" };
  }

  const count = (outcome: RunOutcome) => records.filter(({ alone }) => alone === outcome).length;
  const [solved, notSolved, blocked] = [count("passed"), count("failed"), count("unavailable")];
  // The sandbox or the agent does not work here, so more runs would tell nothing.
  if (blocked >= BLOCKED_RUNS && solved + notSolved === 0) return unclear("blocked");
  if (solved >= EASY_TASKS && notSolved === 0) return unclear("too-easy");
  if (pairs >= PAIRS_WITHOUT_WIN && wins === 0) return unclear("no-gain");

  const failed = records.filter(({ alone, pair }) => alone === "failed" && !pair);
  const unknown = records.flatMap(({ id, alone }, index) =>
    alone === undefined ? [{ id, index }] : [],
  );
  const known = Math.min(failed.length, Math.floor(left / 2));
  const possible = known + Math.min(unknown.length, Math.floor((left - known * 2) / 3));
  if (possible === 0 || evidence * WIN ** possible < PROOF) {
    return unclear(solved > notSolved * 2 ? "too-easy" : "out-of-reach");
  }
  if (failed[0]) return { kind: "pair", id: failed[0].id };
  // Harder after a solved task, easier after one that nobody solved.
  const step = records.length / 8;
  const target = records.length * 0.6 + (solved - unsolved * 2) * step;
  const next = unknown.reduce((best, item) =>
    Math.abs(item.index - target) < Math.abs(best.index - target) ? item : best,
  );
  return { kind: "alone", id: next.id };
}
