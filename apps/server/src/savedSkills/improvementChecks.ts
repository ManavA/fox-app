export type ImprovementChecks = Readonly<Record<string, "passed" | "failed" | "unavailable">>;

export interface ImprovementAttempt {
  readonly baseline: ImprovementChecks;
  readonly candidate: ImprovementChecks;
}

export function compareImprovementAttempts(attempts: ReadonlyArray<ImprovementAttempt>) {
  const names = Object.keys(attempts[0]?.baseline ?? {});
  if (attempts.length < 2 || names.length === 0) return undefined;
  let baseline = 0;
  let candidate = 0;
  const gains = new Map<string, number>();
  const losses = new Map<string, number>();
  for (const attempt of attempts) {
    if (
      Object.keys(attempt.baseline).length !== names.length ||
      Object.keys(attempt.candidate).length !== names.length
    )
      return undefined;
    for (const name of names) {
      if (!Object.hasOwn(attempt.baseline, name) || !Object.hasOwn(attempt.candidate, name))
        return undefined;
      const oldResult = attempt.baseline[name];
      const newResult = attempt.candidate[name];
      if (
        oldResult === undefined ||
        newResult === undefined ||
        oldResult === "unavailable" ||
        newResult === "unavailable"
      )
        return undefined;
      if (oldResult === "passed") baseline++;
      if (newResult === "passed") candidate++;
      if (oldResult === "failed" && newResult === "passed")
        gains.set(name, (gains.get(name) ?? 0) + 1);
      if (oldResult === "passed" && newResult === "failed")
        losses.set(name, (losses.get(name) ?? 0) + 1);
    }
  }
  const repeated = (changes: Map<string, number>) =>
    [...changes.values()].includes(attempts.length);
  return {
    baseline,
    candidate,
    regression: losses.size > 0,
    repeatableGain: repeated(gains),
    repeatableRegression: repeated(losses),
  };
}
