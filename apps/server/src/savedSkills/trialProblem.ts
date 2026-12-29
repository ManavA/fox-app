import { SkillTrialProblem } from "@t3tools/contracts/savedSkills";
import { scrubPersonalText } from "@t3tools/shared/telemetryScrub";
import * as Schema from "effect/Schema";

import type { RunOutcome } from "./trialDecision.ts";
import type { AgentRun, AgentSteps } from "./trialEvents.ts";

/** A run that ended without a result, and why. */
export class TrialProblem extends Schema.TaggedError<TrialProblem>()("TrialProblem", {
  reason: SkillTrialProblem,
  detail: Schema.optionalKey(Schema.String),
}) {}

export interface RunResult {
  readonly outcome: RunOutcome;
  /** Always there for `unavailable`. A run that hit its time limit has it too, and is judged. */
  readonly reason?: SkillTrialProblem;
  readonly detail?: string;
  /** What the agent did. It decides on work and habits, and is not saved. */
  readonly did?: Omit<AgentRun, "timedOut"> & AgentSteps;
}

export const problem = (reason: SkillTrialProblem, detail?: string) =>
  new TrialProblem({ reason, ...(detail ? { detail: lastWords(detail) } : {}) });

export const withoutResult = ({ reason, detail }: TrialProblem): RunResult => ({
  outcome: "unavailable",
  reason,
  ...(detail === undefined ? {} : { detail }),
});

/** The end of a program's output, where it says why it stopped. */
function lastWords(output: string) {
  const lines = output
    .replace(/\u001b\[[\d;]*m/gu, "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  return scrubPersonalText(lines.slice(-4).join(" | ")).slice(-400);
}

const isProblem = Schema.is(TrialProblem);

/** A failure around a run, such as a checkout that Git could not make. */
export const asProblem = (cause: unknown) =>
  isProblem(cause)
    ? cause
    : problem("checkout", cause instanceof Error ? cause.message : String(cause));

/** Reads why Codex stopped from what it printed. */
export function agentProblem(output: string) {
  if (/^bwrap: /mu.test(output)) return problem("sandbox", output);
  if (/usage limit|rate limit|quota/iu.test(output)) return problem("usage-limit", output);
  if (/\b401\b|unauthorized|sign in again|log in again/iu.test(output)) {
    return problem("sign-in", output);
  }
  return problem("agent-failed", output);
}
