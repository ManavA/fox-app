import { expect, it } from "@effect/vitest";

import {
  measureOf,
  nextTrialStep,
  runsOf,
  RUNS_PER_TRIAL,
  type RunOutcome,
  type RunPair,
  type TaskRecord,
} from "./trialDecision.ts";

interface Played {
  readonly outcome: RunOutcome;
  readonly tokens?: number;
  readonly habit?: boolean;
}

/** Plays a whole test. `run` says how a task ends without and with the change. */
function play(
  count: number,
  run: (id: number, change: boolean) => Played,
  options: { readonly habit?: boolean; readonly runs?: number } = {},
) {
  const records = Array.from({ length: count }, (_, id): TaskRecord => ({ id: String(id) }));
  for (;;) {
    const step = nextTrialStep(records, options);
    if (step.kind === "done") {
      return {
        ...step,
        runs: records.reduce((sum, record) => sum + runsOf(record), 0),
        measure: measureOf(records, step.by),
      };
    }
    const id = Number(step.id);
    const [before, after] = [run(id, false), run(id, true)];
    const work = ({ tokens }: Played) => ({ tokens: tokens!, commands: 1, seconds: 1 });
    const pair: RunPair = {
      baseline: before.outcome,
      candidate: after.outcome,
      ...(before.tokens === undefined || after.tokens === undefined
        ? {}
        : { work: { baseline: work(before), candidate: work(after) } }),
      ...(before.habit === undefined || after.habit === undefined
        ? {}
        : { habit: { baseline: before.habit, candidate: after.habit } }),
    };
    const { repeats = [] } = records[id]!;
    records[id] = {
      ...records[id]!,
      ...(step.kind === "pair" ? { pair } : { repeats: [...repeats, pair] }),
    };
  }
}
const passed = (tokens: number): Played => ({ outcome: "passed", tokens });

it("says that a rule saves work when the results stay the same", () => {
  const { verdict, measure, runs } = play(10, (id, change) =>
    passed(change && id !== 3 ? 70 : change ? 110 : 100),
  );
  expect(verdict).toBe("helped");
  expect(measure).toEqual({ by: "work", count: 9, of: 10, percent: -30 });
  expect(runs).toBe(20);
});

it("says that a rule costs more, and does not call a tiny difference a gain", () => {
  expect(play(12, (_, change) => passed(change ? 140 : 100))).toMatchObject({
    verdict: "costs-more",
    measure: { by: "work", percent: 40 },
  });
  expect(play(12, (_, change) => passed(change ? 97 : 100))).toMatchObject({
    verdict: "unclear",
    why: "no-difference",
  });
});

it("never calls a rule helpful that made one result worse", () => {
  let lost = false;
  const once = play(12, (id, change) => {
    if (id !== 2 || !change || lost) return passed(change ? 50 : 100);
    lost = true;
    return { outcome: "failed", tokens: 50 };
  });
  expect(once.verdict).toBe("unclear");
  const always = play(12, (id, change) =>
    id === 2 && change ? { outcome: "failed", tokens: 50 } : passed(change ? 50 : 100),
  );
  expect(always).toMatchObject({ verdict: "harmed", measure: { by: "result" } });
});

it("lets the habit decide when the rule has a check", () => {
  const habit = (share: number) => (id: number, change: boolean) => ({
    ...passed(change ? 150 : 100),
    habit: change || id < share,
  });
  expect(play(12, habit(2), { habit: true })).toMatchObject({
    verdict: "helped",
    measure: { by: "habit", percent: 50 },
  });
  expect(play(12, habit(12), { habit: true })).toMatchObject({
    verdict: "unclear",
    why: "already",
    runs: 8,
  });
});

it("accepts five tasks solved only with the change", () => {
  const { verdict, measure } = play(12, (_, change) => ({
    outcome: change ? "passed" : "failed",
    tokens: 100,
  }));
  expect({ verdict, measure }).toEqual({
    verdict: "helped",
    measure: { by: "result", count: 5, without: 0, of: 5 },
  });
});

it("stops when no run gives a result or nothing can be shown any more", () => {
  const blocked = play(12, () => ({ outcome: "unavailable" }));
  expect(blocked).toMatchObject({ why: "blocked", runs: 3 });
  expect(play(4, () => passed(100))).toMatchObject({ why: "out-of-reach", runs: 0 });
  const unsolved = play(12, () => ({ outcome: "failed", tokens: 1 }));
  expect(unsolved).toMatchObject({ why: "out-of-reach", runs: 8 });
  const mixed = play(40, (id, change) => passed((id % 2 === 0) === change ? 50 : 100));
  expect(mixed.why).toBe("no-difference");
  expect(mixed.runs).toBeLessThanOrEqual(RUNS_PER_TRIAL);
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

/** How often each verdict comes when a rule changes work by `factor`. `spread` is of log tokens. */
export function verdicts(
  { factor = 1, spread = 0.4, solves = 1, keeps = [0.5, 0.5], habit = false, count = 12 },
  rounds = 4_000,
) {
  const next = random(1);
  const noise = () =>
    Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next()) * spread;
  const found = { helped: 0, harmed: 0, "costs-more": 0, unclear: 0 };
  for (let round = 0; round < rounds; round++) {
    const { verdict } = play(
      count,
      (_, change) => ({
        outcome: next() < solves ? "passed" : "failed",
        tokens: 100 * Math.exp(noise()) * (change ? factor : 1),
        habit: next() < keeps[change ? 1 : 0]!,
      }),
      { habit },
    );
    found[verdict]++;
  }
  return Object.fromEntries(Object.entries(found).map(([key, sum]) => [key, sum / rounds]));
}

it("calls a useless rule helpful in at most one of twenty tests", () => {
  for (const solves of [1, 0.9, 0.5]) {
    for (const spread of [0.15, 0.4, 0.8]) {
      const { helped } = verdicts({ solves, spread });
      expect(helped).toBeLessThanOrEqual(0.05);
      expect(verdicts({ solves, spread })["costs-more"]).toBeLessThanOrEqual(0.05);
    }
    // Tasks that end by luck must not refuse a harmless rule.
    expect(verdicts({ solves })["harmed"]).toBeLessThanOrEqual(0.08);
    for (const share of [0.2, 0.5, 0.8]) {
      const { helped } = verdicts({ solves, habit: true, keeps: [share, share] });
      expect(helped).toBeLessThanOrEqual(0.05);
    }
  }
  expect(verdicts({ habit: true, keeps: [0.1, 0.95] })["helped"]).toBeGreaterThan(0.8);
});
