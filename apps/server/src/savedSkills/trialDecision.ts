import type { SkillTrialMeasure, SkillTrialProblem } from "@t3tools/contracts/savedSkills";

export type RunOutcome = "passed" | "failed" | "unavailable";

/** Why a run gave no result, or that its time limit ended it. */
export interface RunNote {
  readonly run: "baseline" | "candidate";
  readonly reason: SkillTrialProblem;
  readonly detail?: string;
}

/** What one run needed. Only the tokens decide: time also depends on the network. */
export interface RunWork {
  readonly tokens: number;
  readonly commands: number;
  readonly seconds: number;
}

/** One task without the change and with it. */
export interface RunPair {
  readonly baseline: RunOutcome;
  readonly candidate: RunOutcome;
  readonly work?: { readonly baseline: RunWork; readonly candidate: RunWork };
  /** Whether each run kept the habit that the rule asks for. */
  readonly habit?: { readonly baseline: boolean; readonly candidate: boolean };
}

export interface TaskRecord {
  readonly id: string;
  readonly pair?: RunPair;
  /** New looks at a task that failed only with the change. */
  readonly repeats?: ReadonlyArray<RunPair>;
  readonly notes?: ReadonlyArray<RunNote>;
}

export type TrialVerdict = "helped" | "harmed" | "costs-more" | "unclear";
/** Why a test ended without an answer. */
export type TrialEnd = "blocked" | "already" | "no-difference" | "out-of-reach";
export type TrialStep =
  | { readonly kind: "pair" | "repeat"; readonly id: string }
  | {
      readonly kind: "done";
      readonly verdict: TrialVerdict;
      readonly by: SkillTrialMeasure["by"];
      readonly why?: TrialEnd;
    };

export const RUNS_PER_TRIAL = 40;
export const MIN_TASKS = 8;
const MAX_PAIRS = 12;
const BLOCKED_PAIRS = 3;
const FIRST_PAIRS = 4;
export const CHANCE = 0.05;
/** A smaller difference in tokens is not worth a verdict. */
const LEAST_PERCENT = 10;
const WIN = 1.9;
const LOSS = 0.1;
/** Five tasks solved only with the change and none only without it. */
const HELP_PROOF = 24;
/** Four losses and no win. A task that fails with the change is played again until this is clear. */
const HARM_PROOF = 13;

const isWon = (pair: RunPair) => pair.baseline === "failed" && pair.candidate === "passed";
const isLost = (pair: RunPair) => pair.baseline === "passed" && pair.candidate === "failed";
const without = ({ baseline, candidate }: RunPair) =>
  baseline === "unavailable" && candidate === "unavailable";
// The second run of a pair is left out if the first gave no result.
export const runsOf = ({ pair, repeats = [] }: TaskRecord) =>
  [...(pair ? [pair] : []), ...repeats].reduce((sum, item) => sum + (without(item) ? 1 : 2), 0);

/** Sign test: at least `better` of `count` coin throws, by luck in at most 1 of 20 tests. */
function clear(better: number, count: number) {
  let ways = 1;
  let tail = 0;
  for (let heads = 0; heads <= count; heads++) {
    if (heads >= better) tail += ways;
    ways = (ways * (count - heads)) / (heads + 1);
  }
  return tail / 2 ** count <= CHANCE;
}

export function tally(records: ReadonlyArray<TaskRecord>) {
  const pairs = records.flatMap(({ pair }) =>
    pair && pair.baseline !== "unavailable" && pair.candidate !== "unavailable" ? [pair] : [],
  );
  const passed = (side: "baseline" | "candidate") =>
    pairs.filter((pair) => pair[side] === "passed").length;
  const ratios = pairs
    .flatMap(({ baseline, candidate, work }) =>
      work && baseline === "passed" && candidate === "passed"
        ? [work.candidate.tokens / work.baseline.tokens]
        : [],
    )
    .toSorted((a, b) => a - b);
  const middle = ratios.length / 2;
  const median =
    ratios.length === 0 ? 1 : (ratios[Math.floor(middle)]! + ratios[Math.ceil(middle) - 1]!) / 2;
  const habits = pairs.flatMap(({ habit }) => (habit ? [habit] : []));
  return {
    total: pairs.length,
    baseline: passed("baseline"),
    candidate: passed("candidate"),
    won: pairs.filter(isWon).length,
    lost: pairs.filter(isLost).length,
    work: {
      total: ratios.length,
      less: ratios.filter((ratio) => ratio < 1).length,
      more: ratios.filter((ratio) => ratio > 1).length,
      percent: Math.round((median - 1) * 100),
    },
    habit: {
      total: habits.length,
      baseline: habits.filter(({ baseline }) => baseline).length,
      candidate: habits.filter(({ candidate }) => candidate).length,
      gained: habits.filter((item) => item.candidate && !item.baseline).length,
      lost: habits.filter((item) => item.baseline && !item.candidate).length,
    },
  };
}

/** The numbers behind a verdict, for one plain line. */
export function measureOf(
  records: ReadonlyArray<TaskRecord>,
  by: SkillTrialMeasure["by"],
): SkillTrialMeasure {
  const { total, baseline, candidate, work, habit } = tally(records);
  const { percent } = work;
  if (by === "work") {
    return { by, count: percent > 0 ? work.more : work.less, of: work.total, percent };
  }
  return by === "habit"
    ? {
        by,
        count: habit.candidate,
        without: habit.baseline,
        of: habit.total,
        ...(work.total > 0 ? { percent } : {}),
      }
    : { by, count: candidate, without: baseline, of: total };
}

/**
 * Harm comes first, then tasks solved only with the change, then the habit or the tokens. A helpful
 * change never made a result worse. A test ends early only when the rest cannot matter.
 */
export function nextTrialStep(
  records: ReadonlyArray<TaskRecord>,
  options: { readonly runs?: number; readonly habit?: boolean } = {},
): TrialStep {
  const by = options.habit ? "habit" : "work";
  const done = (verdict: TrialVerdict, measure: SkillTrialMeasure["by"] = by): TrialStep => ({
    kind: "done",
    verdict,
    by: measure,
  });
  const unclear = (why: TrialEnd): TrialStep => ({ kind: "done", verdict: "unclear", by, why });
  const left =
    (options.runs ?? RUNS_PER_TRIAL) - records.reduce((sum, record) => sum + runsOf(record), 0);

  const { total, baseline, candidate, won, lost, work, habit } = tally(records);
  const again = records.flatMap(({ repeats = [] }) => repeats);
  const losses = lost + again.filter(isLost).length;
  const wins = won + again.filter(isWon).length;
  if (WIN ** losses * LOSS ** wins >= HARM_PROOF) return done("harmed", "result");
  const suspect = records.find(
    ({ pair, repeats = [] }) => pair && isLost(pair) && repeats.every(isLost),
  );
  if (suspect) return left >= 2 ? { kind: "repeat", id: suspect.id } : unclear("out-of-reach");
  const stake = WIN ** won * LOSS ** lost;
  if (stake >= HELP_PROOF) return done("helped", "result");

  const played = records.filter(({ pair }) => pair);
  if (played.length >= BLOCKED_PAIRS && total === 0) return unclear("blocked");
  // Nobody solves these tasks.
  if (total >= FIRST_PAIRS && baseline + candidate === 0) return unclear("out-of-reach");
  const open = Math.max(0, Math.min(records.length, MAX_PAIRS) - played.length);
  const more = Math.min(open, Math.floor(left / 2));
  const sure = (better: number, count: number) => clear(better, count + more);
  const possible = (better: number, count: number) => clear(better + more, count + more);
  const changed = habit.gained + habit.lost;
  const compared = work.less + work.more;
  let hope = baseline < total && stake * WIN ** more >= HELP_PROOF;
  if (options.habit) {
    if (lost === 0 && sure(habit.gained, changed)) return done("helped");
    if (habit.total >= FIRST_PAIRS && habit.baseline === habit.total) return unclear("already");
    hope ||= lost === 0 && possible(habit.gained, changed);
  } else {
    if (lost === 0 && work.percent <= -LEAST_PERCENT && sure(work.less, compared)) {
      return done("helped");
    }
    if (work.percent >= LEAST_PERCENT && sure(work.more, compared)) return done("costs-more");
    hope ||= (lost === 0 && possible(work.less, compared)) || possible(work.more, compared);
  }
  const next = records.find(({ pair }) => !pair);
  if (hope && more > 0 && next) return { kind: "pair", id: next.id };
  return unclear(
    (options.habit ? habit.total : compared) >= MIN_TASKS / 2 ? "no-difference" : "out-of-reach",
  );
}
