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
  if (!candidate.available) return baseline;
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
