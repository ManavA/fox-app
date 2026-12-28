import * as Schema from "effect/Schema";
import { improvementGate, minimumWriterPairs } from "./improvementGate.ts";

export const WriterPair = Schema.Struct({
  baseline: Schema.optionalKey(Schema.Boolean),
  challenger: Schema.optionalKey(Schema.Boolean),
  fresh: Schema.Boolean,
  challengerFirst: Schema.Boolean,
});
export type WriterPair = typeof WriterPair.Type;

export function writerResult(
  pairs: readonly Pick<WriterPair, "baseline" | "challenger" | "fresh">[],
  candidate: number,
) {
  const eligible = pairs.filter(
    ({ fresh, baseline, challenger }) =>
      fresh && baseline !== undefined && challenger !== undefined,
  );
  return {
    baseline: eligible.filter(({ baseline }) => baseline).length,
    candidate: eligible.filter(({ challenger }) => challenger).length,
    total: eligible.length,
    verdict: improvementGate(
      eligible.map(({ baseline, challenger }) => ({
        baseline: baseline ? "passed" : "failed",
        candidate: challenger ? "passed" : "failed",
      })),
      { candidate, examSize: minimumWriterPairs(candidate) },
    ),
  };
}
