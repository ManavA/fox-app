import * as Effect from "effect/Effect";
import * as Random from "effect/Random";

import {
  nextTrialStep,
  type RunOutcome,
  type TaskRecord,
  type TrialVerdict,
} from "./trialDecision.ts";

/**
 * Plays tasks with and without a change until the result is clear or the limit is reached.
 * `run` answers `undefined` to stop, and a later call goes on from the saved records.
 */
export const runTrial = Effect.fn("SkillImprovement.runTrial")(function* <E, R, E2, R2>(input: {
  readonly records: ReadonlyArray<TaskRecord>;
  readonly runs?: number;
  readonly run: (id: string, change: boolean) => Effect.Effect<RunOutcome | undefined, E, R>;
  readonly save: (records: ReadonlyArray<TaskRecord>) => Effect.Effect<void, E2, R2>;
}) {
  const records = [...input.records];
  for (;;) {
    const step = nextTrialStep(records, input.runs);
    if (step.kind === "done") return { records, verdict: step.verdict satisfies TrialVerdict };
    const { kind, id } = step;
    const index = records.findIndex((record) => record.id === id);
    let result: Partial<TaskRecord>;
    if (kind === "alone" || kind === "kept") {
      const outcome = yield* input.run(id, kind === "kept");
      if (outcome === undefined) return;
      result = { [kind]: outcome };
    } else {
      const changeFirst = (yield* Random.nextIntBetween(0, 2)) === 0;
      const first = yield* input.run(id, changeFirst);
      const second = first && (yield* input.run(id, !changeFirst));
      if (first === undefined || second === undefined) return;
      result = {
        [kind]: changeFirst
          ? { baseline: second, candidate: first }
          : { baseline: first, candidate: second },
      };
    }
    records[index] = { ...records[index]!, ...result };
    yield* input.save(records);
  }
});
