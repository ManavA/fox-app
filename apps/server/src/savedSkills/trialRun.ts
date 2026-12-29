import * as Effect from "effect/Effect";
import * as Random from "effect/Random";

import {
  nextTrialStep,
  type RunNote,
  type RunPair,
  type RunWork,
  type TaskRecord,
} from "./trialDecision.ts";
import type { Habit } from "./trialHabit.ts";
import type { RunResult } from "./trialProblem.ts";

const workOf = ({ did }: RunResult): RunWork | undefined =>
  did?.tokens
    ? {
        tokens: did.tokens,
        commands: did.steps.filter((step) => "command" in step).length,
        seconds: Math.round(did.seconds),
      }
    : undefined;

/**
 * Plays tasks with and without a change until the result is clear or the limit is reached.
 * `run` answers `undefined` to stop, and a later call goes on from the saved records.
 */
export const runTrial = Effect.fn("SkillImprovement.runTrial")(function* <E, R, E2, R2>(input: {
  readonly records: ReadonlyArray<TaskRecord>;
  readonly runs?: number;
  /** The check for what the change asks for, if there is one. */
  readonly habit?: Habit | undefined;
  readonly run: (id: string, change: boolean) => Effect.Effect<RunResult | undefined, E, R>;
  readonly save: (records: ReadonlyArray<TaskRecord>) => Effect.Effect<void, E2, R2>;
}) {
  const records = [...input.records];
  const { habit } = input;
  for (;;) {
    const step = nextTrialStep(records, {
      ...(input.runs === undefined ? {} : { runs: input.runs }),
      habit: habit !== undefined,
    });
    if (step.kind === "done") return { ...step, records };
    const { kind, id } = step;
    const index = records.findIndex((record) => record.id === id);
    const record = records[index]!;
    const changeFirst = (yield* Random.nextIntBetween(0, 2)) === 0;
    const first = yield* input.run(id, changeFirst);
    if (!first) return;
    const second: RunResult | undefined =
      first.outcome === "unavailable"
        ? { outcome: "unavailable" }
        : yield* input.run(id, !changeFirst);
    if (!second) return;
    const [baseline, candidate] = changeFirst ? [second, first] : [first, second];
    const notes: RunNote[] = [...(record.notes ?? [])];
    for (const [run, { reason, detail }] of [
      ["baseline", baseline],
      ["candidate", candidate],
    ] as const) {
      if (reason) notes.push({ run, reason, ...(detail === undefined ? {} : { detail }) });
    }
    const [before, after] = [workOf(baseline), workOf(candidate)];
    const pair: RunPair = {
      baseline: baseline.outcome,
      candidate: candidate.outcome,
      ...(before && after ? { work: { baseline: before, candidate: after } } : {}),
      ...(habit && baseline.did && candidate.did
        ? {
            habit: {
              baseline: habit.holds(baseline.did),
              candidate: habit.holds(candidate.did),
            },
          }
        : {}),
    };
    records[index] = {
      ...record,
      ...(kind === "pair" ? { pair } : { repeats: [...(record.repeats ?? []), pair] }),
      ...(notes.length > 0 ? { notes } : {}),
    };
    yield* input.save(records);
  }
});
