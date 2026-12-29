import * as Effect from "effect/Effect";
import * as Random from "effect/Random";

import { nextTrialStep, type RunNote, type TaskRecord } from "./trialDecision.ts";
import type { RunResult } from "./trialProblem.ts";

/**
 * Plays tasks with and without a change until the result is clear or the limit is reached.
 * `run` answers `undefined` to stop, and a later call goes on from the saved records.
 */
export const runTrial = Effect.fn("SkillImprovement.runTrial")(function* <E, R, E2, R2>(input: {
  /** From the easiest task to the hardest. */
  readonly records: ReadonlyArray<TaskRecord>;
  readonly runs?: number;
  readonly run: (id: string, change: boolean) => Effect.Effect<RunResult | undefined, E, R>;
  readonly save: (records: ReadonlyArray<TaskRecord>) => Effect.Effect<void, E2, R2>;
}) {
  const records = [...input.records];
  for (;;) {
    const step = nextTrialStep(records, input.runs);
    if (step.kind === "done") return { ...step, records };
    const { kind, id } = step;
    const index = records.findIndex((record) => record.id === id);
    const notes: RunNote[] = [...(records[index]!.notes ?? [])];
    const note = (run: RunNote["run"], { outcome, reason, detail }: RunResult) => {
      if (reason) notes.push({ run, reason, ...(detail === undefined ? {} : { detail }) });
      return outcome;
    };
    let result: Partial<TaskRecord>;
    if (kind === "alone" || kind === "kept") {
      const played = yield* input.run(id, kind === "kept");
      if (played === undefined) return;
      result = { [kind]: note(kind, played) };
    } else {
      const changeFirst = (yield* Random.nextIntBetween(0, 2)) === 0;
      const first = yield* input.run(id, changeFirst);
      const second = first && (yield* input.run(id, !changeFirst));
      if (first === undefined || second === undefined) return;
      const [baseline, candidate] = changeFirst ? [second, first] : [first, second];
      result = {
        [kind]: {
          baseline: note("baseline", baseline),
          candidate: note("candidate", candidate),
        },
      };
    }
    records[index] = { ...records[index]!, ...result, ...(notes.length > 0 ? { notes } : {}) };
    yield* input.save(records);
  }
});
