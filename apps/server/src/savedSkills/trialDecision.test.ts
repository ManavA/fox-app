import { expect, it } from "@effect/vitest";

import {
  countPairs,
  nextTrialStep,
  runsOf,
  RUNS_PER_TRIAL,
  type RunOutcome,
  type TaskRecord,
  type TrialVerdict,
} from "./trialDecision.ts";

const tasks = (count: number) =>
  Array.from({ length: count }, (_, index): TaskRecord => ({ id: String(index) }));

/** Plays a whole test. `solves` says how a task ends without and with the change. */
function play(
  count: number,
  solves: (id: number, change: boolean) => RunOutcome,
): { verdict: TrialVerdict; runs: number; records: TaskRecord[] } {
  const records = tasks(count);
  for (;;) {
    const step = nextTrialStep(records);
    if (step.kind === "done") {
      return {
        verdict: step.verdict,
        runs: records.reduce((sum, record) => sum + runsOf(record), 0),
        records,
      };
    }
    const index = Number(step.id);
    const pair = () => ({ baseline: solves(index, false), candidate: solves(index, true) });
    records[index] = {
      ...records[index]!,
      ...(step.kind === "alone"
        ? { alone: solves(index, false) }
        : step.kind === "kept"
          ? { kept: solves(index, true) }
          : step.kind === "pair"
            ? { pair: pair() }
            : { repeat: pair() }),
    };
  }
}
const says = (passed: boolean): RunOutcome => (passed ? "passed" : "failed");

it("accepts four tasks solved only with the change, and checks tasks that already worked", () => {
  const { verdict, records } = play(12, (id, change) => says(change || id % 3 === 0));
  expect(verdict).toBe("helped");
  expect(countPairs(records)).toEqual({ total: 4, baseline: 0, candidate: 4 });
  expect(records.filter(({ kept }) => kept === "passed").length).toBeGreaterThan(0);
});

it("refuses a change that breaks a working task twice", () => {
  expect(play(12, (id, change) => says(id === 0 ? !change : change)).verdict).toBe("harmed");
});

it("stops early when nothing can be shown, and never passes the limit", () => {
  expect(play(12, () => "failed")).toMatchObject({ verdict: "unclear", runs: 12 });
  expect(play(3, (_, change) => says(change))).toMatchObject({ verdict: "unclear", runs: 0 });
  expect(play(12, () => "unavailable").verdict).toBe("unclear");
  const long = play(40, (id, change) => says(id % 2 === 0 ? change : !change));
  expect(long.runs).toBeLessThanOrEqual(RUNS_PER_TRIAL);
});

/** A small fixed generator, so that the result is the same on every run. */
function random(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** How often a test ends well when tasks succeed with these chances and the change adds `help`. */
function chanceOfKeeping(
  chances: ReadonlyArray<number>,
  help: number,
  rounds = 20_000,
  count = 16,
) {
  const next = random(1);
  let kept = 0;
  for (let round = 0; round < rounds; round++) {
    const base = Array.from({ length: count }, () => chances[Math.floor(next() * chances.length)]!);
    const { verdict } = play(count, (id, change) =>
      says(next() < Math.min(1, base[id]! + (change ? help : 0))),
    );
    if (verdict === "helped") kept++;
  }
  return kept / rounds;
}

it("keeps a useless change in at most one of twenty tests", () => {
  for (const chances of [[0.2], [0.3], [0.4], [0.5], [0.8], [0, 0.5, 1]]) {
    for (const count of [12, 40]) {
      expect(chanceOfKeeping(chances, 0, 4_000, count)).toBeLessThanOrEqual(0.05);
    }
  }
  expect(chanceOfKeeping([0, 0.1, 0.2], 0.8, 4_000)).toBeGreaterThan(0.8);
});
