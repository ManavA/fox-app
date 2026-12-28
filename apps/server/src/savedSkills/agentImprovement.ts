import { compareImprovementAttempts, type ImprovementAttempt } from "./improvementChecks.ts";

export interface AgentComparison {
  readonly caseId: string;
  readonly hidden: boolean;
  readonly runs: ReadonlyArray<ImprovementAttempt>;
}

export function chooseTestedAgent<T>(
  baseline: T,
  candidate: {
    readonly id: T;
    readonly available: boolean;
    readonly cases: ReadonlyArray<AgentComparison>;
  },
): T {
  if (!candidate.available || candidate.cases.length < 10) return baseline;
  const seen = new Set<string>();
  let visible = false;
  let hiddenGain = false;
  for (const task of candidate.cases) {
    if (seen.has(task.caseId)) return baseline;
    seen.add(task.caseId);
    const result = compareImprovementAttempts(task.runs);
    if (!result || result.regression) return baseline;
    visible ||= !task.hidden;
    hiddenGain ||= task.hidden && result.repeatableGain;
  }
  return visible && hiddenGain ? candidate.id : baseline;
}

export function bestRecordedAgent<T>(
  tasks: ReadonlyArray<{
    readonly outcomes: ReadonlyMap<T, ImprovementAttempt["baseline"]>;
  }>,
) {
  const models = new Set(tasks.flatMap(({ outcomes }) => [...outcomes.keys()]));
  if (models.size < 2) return;
  const best = [...models].filter((model) =>
    [...models].every((other) => {
      if (other === model) return true;
      let compared = 0;
      let improved = false;
      for (const { outcomes } of tasks) {
        const baseline = outcomes.get(other);
        const candidate = outcomes.get(model);
        if (!baseline || !candidate) continue;
        // A single recorded task is one comparison, even if both agents ran many checks.
        const names = Object.keys(baseline);
        if (!names.length || names.length !== Object.keys(candidate).length) continue;
        if (
          names.some(
            (name) =>
              !Object.hasOwn(candidate, name) ||
              baseline[name] === "unavailable" ||
              candidate[name] === "unavailable",
          )
        )
          continue;
        compared++;
        if (names.some((name) => baseline[name] === "passed" && candidate[name] === "failed"))
          return false;
        improved ||= names.some(
          (name) => baseline[name] === "failed" && candidate[name] === "passed",
        );
      }
      return compared >= 10 && improved;
    }),
  );
  return best.length === 1 ? best[0] : undefined;
}
