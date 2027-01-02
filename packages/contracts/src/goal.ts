import * as Schema from "effect/Schema";

import { ProjectId, RunId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

export const GoalCheck = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("command"),
    command: TrimmedNonEmptyString.check(Schema.isMaxLength(2_000)),
  }),
  /** The page, drawn as a visitor without an account sees it, contains this text. */
  Schema.Struct({
    type: Schema.Literal("page"),
    url: TrimmedNonEmptyString.check(Schema.isMaxLength(2_000), Schema.isPattern(/^https?:\/\//iu)),
    text: TrimmedNonEmptyString.check(Schema.isMaxLength(500)),
  }),
]);
export type GoalCheck = typeof GoalCheck.Type;

export const GoalChecks = Schema.Array(GoalCheck).check(Schema.isMaxLength(12));

export const GoalLimits = Schema.Struct({
  minutes: Schema.optionalKey(Count.check(Schema.isLessThanOrEqualTo(60 * 24 * 7))),
  turns: Schema.optionalKey(Count.check(Schema.isLessThanOrEqualTo(1_000))),
  /** Counts only where the provider reports tokens. */
  tokens: Schema.optionalKey(Count),
});
export type GoalLimits = typeof GoalLimits.Type;

export const DEFAULT_GOAL_LIMITS: GoalLimits = { minutes: 120, turns: 20, tokens: 5_000_000 };

export const GoalStatus = Schema.Literals([
  "working",
  "checking",
  "reviewing",
  "paused",
  /** The provider's usage limit holds it. */
  "limited",
  "reached",
  "stopped",
]);
export type GoalStatus = typeof GoalStatus.Type;
export const isGoalOver = (status: GoalStatus) => status === "reached" || status === "stopped";

export const GoalStopReason = Schema.Literals([
  "time",
  "turns",
  "tokens",
  "no-progress",
  "agent-failed",
  /** It was reached, and a check fails on the files as they are now. */
  "changed",
  "no-reviewer",
  "person",
  "chat-closed",
]);
export type GoalStopReason = typeof GoalStopReason.Type;

/** What paused a goal when it was not the person's own click on Pause. */
export const GoalPauseReason = Schema.Literals(["turn-stopped", "restart"]);
export type GoalPauseReason = typeof GoalPauseReason.Type;

export const GoalCheckResult = Schema.Struct({
  check: GoalCheck,
  status: Schema.Literals(["passed", "failed", "timed-out", "cannot-run"]),
  /** Null when it did not end by itself, and for a page. */
  exitCode: Schema.NullOr(Schema.Int),
  /** The end of what it printed. */
  output: Schema.String,
  durationMs: Schema.Int,
});
export type GoalCheckResult = typeof GoalCheckResult.Type;

export const GoalReview = Schema.Struct({
  /** `unknown`: nobody could look, or the answer could not be read. */
  verdict: Schema.Literals(["reached", "not-reached", "unknown"]),
  text: Schema.String,
  agent: Schema.NullOr(Schema.String),
  /** No other agent or model was ready, so the same model looked in a new chat. */
  sameModel: Schema.optionalKey(Schema.Literal(true)),
  threadId: Schema.NullOr(ThreadId),
  /** The files changed after this answer. */
  outdated: Schema.optionalKey(Schema.Literal(true)),
});
export type GoalReview = typeof GoalReview.Type;

/** One way in which a changed test became easier to pass, with the line that shows it. */
export const GoalEasierTest = Schema.Struct({
  file: Schema.String,
  kind: Schema.Literals([
    "bar-lowered",
    "cases-removed",
    "expected-changed",
    "grader-changed",
    "judge-added",
    "skipped",
    "checks-removed",
  ]),
  line: Schema.String,
});
export type GoalEasierTest = typeof GoalEasierTest.Type;

export const Goal = Schema.Struct({
  goalId: TrimmedNonEmptyString,
  threadId: ThreadId,
  projectId: ProjectId,
  text: Schema.String,
  checks: Schema.Array(GoalCheck),
  limits: GoalLimits,
  /** Another ready agent may take over when this one is stuck or out of usage. */
  otherAgent: Schema.Boolean,
  status: GoalStatus,
  stopReason: Schema.NullOr(GoalStopReason),
  /** Counts only while the goal is paused. */
  pauseReason: Schema.optionalKey(GoalPauseReason),
  /** What is not there yet, in the words of the checks or the reviewer. */
  missing: Schema.Array(Schema.String),
  /** Waits for the person's answer in the chat. */
  needsYou: Schema.Boolean,
  /** The host saves power, so checks and the next turn wait. */
  held: Schema.Boolean,
  turns: Schema.Int,
  /** Null while the provider reported none. */
  tokens: Schema.NullOr(Schema.Int),
  /** Without the time it was paused or waited for the person. */
  workedMs: Schema.Int,
  /** Set while the clock runs; add the time since then to `workedMs`. */
  workingSince: Schema.NullOr(Schema.String),
  results: Schema.Array(GoalCheckResult),
  /** The files changed after these results, so they say nothing about the files as they are. */
  changedSince: Schema.Boolean,
  /** The person asked to run the checks of an ended goal again. */
  rechecking: Schema.optionalKey(Schema.Boolean),
  review: Schema.NullOr(GoalReview),
  /** Test files and check settings that changed since the goal began. */
  editedTests: Schema.Array(Schema.String),
  easierTests: Schema.optionalKey(Schema.Array(GoalEasierTest)),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  endedAt: Schema.NullOr(Schema.String),
});
export type Goal = typeof Goal.Type;

/** What Fox found after one turn. */
export const GoalTurn = Schema.Struct({
  turn: Schema.Int,
  at: Schema.String,
  agent: Schema.String,
  passed: Schema.Int,
  checks: Schema.Int,
  missing: Schema.Array(Schema.String),
  /** The turn that was checked, and how each check ended on the files it left. */
  runId: Schema.optionalKey(RunId),
  results: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        passed: Schema.Boolean,
        exitCode: Schema.NullOr(Schema.Int),
      }),
    ),
  ),
  next: Schema.Literals(["continue", "other-approach", "other-agent", "reached", "stopped"]),
});
export type GoalTurn = typeof GoalTurn.Type;

export const GoalList = Schema.Struct({
  goals: Schema.Array(Goal),
  /** Only for one chat, newest last. */
  turns: Schema.Array(GoalTurn),
  /** Only for one chat between turns: whether its files differ from those its last turn left. */
  filesChanged: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  /** Names the files as they are; another value means they changed. */
  files: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type GoalList = typeof GoalList.Type;

const GoalSettings = {
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(20_000)),
  checks: GoalChecks,
  limits: GoalLimits,
  otherAgent: Schema.Boolean,
};
export const GoalStart = Schema.Struct({
  threadId: ThreadId,
  ...GoalSettings,
});
export type GoalStart = typeof GoalStart.Type;

export const GoalAction = Schema.Struct({
  goalId: TrimmedNonEmptyString,
  action: Schema.Union([
    Schema.Struct({ type: Schema.Literal("pause") }),
    /** Also goes on with a stopped goal, with new counts for its limits. */
    Schema.Struct({ type: Schema.Literal("resume") }),
    Schema.Struct({ type: Schema.Literal("stop") }),
    /** Takes an ended goal off the chat. */
    Schema.Struct({ type: Schema.Literal("dismiss") }),
    /** Runs the checks of an ended goal on the files as they are now. */
    Schema.Struct({ type: Schema.Literal("recheck") }),
    Schema.Struct({ type: Schema.Literal("edit"), ...GoalSettings }),
  ]),
});
export type GoalAction = typeof GoalAction.Type;

export const GoalProposal = Schema.Struct({
  checks: Schema.Array(
    Schema.Struct({
      check: GoalCheck,
      kind: Schema.Literals(["test", "types", "build", "lint", "last"]),
    }),
  ),
});
export type GoalProposal = typeof GoalProposal.Type;

export class GoalError extends Schema.TaggedError<GoalError>()("GoalError", {
  message: Schema.String,
}) {}
