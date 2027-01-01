import * as Schema from "effect/Schema";

import { GitRefName, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { GoalCheckResult } from "./goal.ts";
import { ModelSelection } from "./modelSelection.ts";
import { RuntimeMode } from "./providerPolicy.ts";

const Between = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));
const Command = TrimmedNonEmptyString.check(Schema.isMaxLength(2_000));

export const PlanApp = Schema.Struct({
  project: ProjectId,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(80)),
  /** Runs in each clean copy before the checks, such as an install. */
  prepare: Schema.optionalKey(Command),
  checks: Schema.Array(Command).check(Schema.isMinLength(1), Schema.isMaxLength(6)),
  /** Names of environment variables the checks need besides the usual ones. */
  env: Schema.optionalKey(
    Schema.Array(Schema.String.check(Schema.isPattern(/^[A-Za-z_][A-Za-z0-9_]{0,99}$/u))).check(
      Schema.isMaxLength(20),
    ),
  ),
  /** One more thing the agent must know in this app. */
  note: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(2_000))),
});
export type PlanApp = typeof PlanApp.Type;

export const PlanBody = Schema.Struct({
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  when: Schema.Struct({
    project: ProjectId,
    branch: GitRefName,
    /** `pushed` follows the branch on `origin`, `local` the branch in the project folder. */
    commits: Schema.Literals(["pushed", "local"]),
  }),
  task: TrimmedNonEmptyString.check(Schema.isMaxLength(8_000)),
  apps: Schema.Array(PlanApp).check(Schema.isMinLength(1), Schema.isMaxLength(12)),
  agent: ModelSelection,
  mode: RuntimeMode,
  limits: Schema.Struct({
    atOnce: Between(1, 4),
    minutes: Between(1, 240),
    runsPerDay: Between(1, 24),
  }),
});
export type PlanBody = typeof PlanBody.Type;

export const PlanAppStatus = Schema.Literals([
  "waiting",
  /** Its checks run on the code as it was. */
  "checking-before",
  "working",
  "checking",
  "passed",
  /** The checks passed, and the agent changed tests or what the checks run. */
  "passed-tests-changed",
  "failed",
  /** The agent changed nothing, and the checks pass on the code as it is. */
  "unchanged",
  /** A check could not run or did not end in time, so nothing is known. */
  "not-checked",
  "not-finished",
  /** The project folder could not be reached. It is tried again. */
  "unreachable",
]);
export type PlanAppStatus = typeof PlanAppStatus.Type;
export const isPlanAppOpen = (status: PlanAppStatus) =>
  status === "waiting" ||
  status === "checking-before" ||
  status === "working" ||
  status === "checking";

export const PlanProblem = Schema.Literals([
  "agent-failed",
  "agent-stuck",
  "no-commit",
  "other-commit",
  "uncommitted",
  "not-based",
  "git",
  "stopped",
]);
export type PlanProblem = typeof PlanProblem.Type;

export const PlanAppResult = Schema.Struct({
  project: ProjectId,
  name: Schema.String,
  status: PlanAppStatus,
  problem: Schema.NullOr(PlanProblem),
  /** The agent's or Git's own words about the problem. */
  detail: Schema.NullOr(Schema.String),
  base: Schema.NullOr(Schema.String),
  commit: Schema.NullOr(Schema.String),
  threadId: Schema.NullOr(ThreadId),
  before: Schema.Array(GoalCheckResult),
  after: Schema.Array(GoalCheckResult),
  changedTests: Schema.Array(Schema.String),
  files: Schema.NullOr(Schema.Int),
});
export type PlanAppResult = typeof PlanAppResult.Type;

export const PlanRun = Schema.Struct({
  runId: TrimmedNonEmptyString,
  version: Schema.Int,
  kind: Schema.Literals(["try", "run"]),
  from: Schema.String,
  to: Schema.String,
  state: Schema.Literals(["queued", "running", "ended"]),
  startedAt: Schema.String,
  endedAt: Schema.NullOr(Schema.String),
  apps: Schema.Array(PlanAppResult),
});
export type PlanRun = typeof PlanRun.Type;

export const PlanState = Schema.Literals(["draft", "on", "paused", "off"]);
export type PlanState = typeof PlanState.Type;

export const PlanLook = Schema.Struct({
  at: Schema.String,
  nextAt: Schema.NullOr(Schema.String),
  problem: Schema.NullOr(Schema.Literals(["unreachable", "no-branch", "git"])),
  /** Looks in a row that found no answer. */
  misses: Schema.Int,
  /** A change waits for tomorrow's runs. */
  held: Schema.Boolean,
});
export type PlanLook = typeof PlanLook.Type;

export const Plan = Schema.Struct({
  planId: TrimmedNonEmptyString,
  threadId: Schema.NullOr(ThreadId),
  state: PlanState,
  /** The newest version, which is a draft until it is the one that is on. */
  version: Schema.Int,
  body: PlanBody,
  /** The version that a person turned on, and who did. */
  approved: Schema.NullOr(
    Schema.Struct({ version: Schema.Int, at: Schema.String, by: Schema.String }),
  ),
  look: Schema.NullOr(PlanLook),
  /** Newest first. */
  runs: Schema.Array(PlanRun),
  updatedAt: Schema.String,
});
export type Plan = typeof Plan.Type;

export const PlanList = Schema.Struct({
  plans: Schema.Array(Plan),
  workflows: Schema.Boolean,
  /** Whether this client may try plans and turn them on. */
  mayApprove: Schema.Boolean,
});
export type PlanList = typeof PlanList.Type;

export const PlanSubscribe = Schema.Struct({ threadId: Schema.optionalKey(ThreadId) });
export const PlanAction = Schema.Struct({
  planId: TrimmedNonEmptyString,
  /** The version the person saw. Another one by now refuses the action. */
  version: Schema.Int,
  action: Schema.Literals(["try", "turn-on", "turn-off", "remove"]),
});
export type PlanAction = typeof PlanAction.Type;

export class PlanError extends Schema.TaggedError<PlanError>()("PlanError", {
  code: Schema.Literals([
    "not-a-person",
    "not-found",
    "other-version",
    "workflows-off",
    "running",
    "no-change-to-try",
    "invalid",
    "failed",
  ]),
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}
