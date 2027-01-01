import * as Schema from "effect/Schema";

import { RunId, ThreadId, TrimmedNonEmptyString, TurnItemId } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { RaceStart } from "./swarm.ts";

/**
 * What Fox holds of the files after a step. `saved`: a snapshot of its own. `same`: nothing
 * changed since the step before. `removed`: thinned out later. `unsaved`: no snapshot was made.
 */
export const RunStepFiles = Schema.Literals(["saved", "same", "removed", "unsaved"]);
export type RunStepFiles = typeof RunStepFiles.Type;

export const RunStep = Schema.Struct({
  itemId: TurnItemId,
  /** Counts from 1 within the run. */
  number: Schema.Int,
  kind: Schema.Literals(["command", "edit", "search", "agent", "tool"]),
  label: Schema.String,
  running: Schema.Boolean,
  failed: Schema.Boolean,
  /** When it ended, in epoch milliseconds. */
  endedAt: Schema.optionalKey(Schema.Number),
  exitCode: Schema.optionalKey(Schema.Int),
  /** It reached something outside this computer, which going back does not undo. */
  permanent: Schema.optionalKey(Schema.Literals(["pushed", "published", "sent"])),
  files: RunStepFiles,
  /** Why there is no snapshot. */
  unsavedReason: Schema.optionalKey(
    Schema.Literals(["too_large", "slow", "busy", "no_repository"]),
  ),
  /** Steps that ended before one snapshot could be made share it. */
  sharedWith: Schema.optionalKey(Schema.Int),
  changedFiles: Schema.optionalKey(Schema.Int),
  additions: Schema.optionalKey(Schema.Int),
  deletions: Schema.optionalKey(Schema.Int),
});
export type RunStep = typeof RunStep.Type;

export const RunStepsTarget = Schema.Struct({ threadId: ThreadId, runId: RunId });
export type RunStepsTarget = typeof RunStepsTarget.Type;

export const RunStepList = Schema.Struct({
  ...RunStepsTarget.fields,
  running: Schema.Boolean,
  /** Earlier steps are left out of a very long run. */
  omitted: Schema.Int,
  startSaved: Schema.Boolean,
  steps: Schema.Array(RunStep),
});
export type RunStepList = typeof RunStepList.Type;

export const RunStepDiffInput = Schema.Struct({
  ...RunStepsTarget.fields,
  itemId: TurnItemId,
  /** `step`: since the snapshot before it. `run`: since the run began. */
  since: Schema.Literals(["step", "run"]),
  ignoreWhitespace: Schema.optionalKey(Schema.Boolean),
});
export type RunStepDiffInput = typeof RunStepDiffInput.Type;

export const RunStepDiff = Schema.Struct({
  diff: Schema.String,
  truncated: Schema.Boolean,
  /** The step whose snapshot is shown; earlier than the one asked for when that has none. */
  shownStep: Schema.Int,
  /** The step compared with; 0 is the start of the run. */
  fromStep: Schema.Int,
});
export type RunStepDiff = typeof RunStepDiff.Type;

export const RunStepFileInput = Schema.Struct({
  ...RunStepsTarget.fields,
  itemId: TurnItemId,
  path: TrimmedNonEmptyString,
});
export type RunStepFileInput = typeof RunStepFileInput.Type;

export const RunStepFile = Schema.Struct({
  state: Schema.Literals(["text", "binary", "too_large", "missing"]),
  contents: Schema.String,
});
export type RunStepFile = typeof RunStepFile.Type;

export const RunStepBranchInput = Schema.Struct({
  ...RunStepsTarget.fields,
  itemId: TurnItemId,
  /** Chosen by the client, so a repeated request makes one chat. */
  newThreadId: ThreadId,
  instructions: TrimmedNonEmptyString.check(Schema.isMaxLength(100_000)),
  modelSelection: Schema.optionalKey(ModelSelection),
  /** Starts these against each other from the step instead of one agent. */
  race: Schema.optionalKey(RaceStart.fields.agents),
});
export type RunStepBranchInput = typeof RunStepBranchInput.Type;

export const RunStepBranchResult = Schema.Struct({ threadId: ThreadId });
export type RunStepBranchResult = typeof RunStepBranchResult.Type;

export const RunStepSearchInput = Schema.Struct({
  ...RunStepsTarget.fields,
  command: TrimmedNonEmptyString.check(Schema.isMaxLength(10_000)),
});
export type RunStepSearchInput = typeof RunStepSearchInput.Type;

export const RunStepCheck = Schema.Struct({
  /** 0 is the start of the run. */
  step: Schema.Int,
  result: Schema.Literals(["running", "passed", "failed", "skipped"]),
  exitCode: Schema.NullOr(Schema.Int),
  durationMs: Schema.Int,
  output: Schema.String,
});
export type RunStepCheck = typeof RunStepCheck.Type;

export const RunStepSearch = Schema.Struct({
  ...RunStepsTarget.fields,
  command: Schema.String,
  state: Schema.Literals([
    "preparing",
    "running",
    "found",
    "passes_at_end",
    "fails_at_start",
    "unclear",
    "stopped",
    "error",
  ]),
  /** Snapshots in the range when the search began, the start of the run included. */
  candidates: Schema.Int,
  checks: Schema.Array(RunStepCheck),
  /** The first step where the command failed, and the last before it where it passed. */
  badStep: Schema.optionalKey(Schema.Int),
  goodStep: Schema.optionalKey(Schema.Int),
  message: Schema.optionalKey(Schema.String),
});
export type RunStepSearch = typeof RunStepSearch.Type;

export class RunStepsError extends Schema.TaggedError<RunStepsError>()("RunStepsError", {
  reason: Schema.Literals(["not_found", "no_snapshot", "busy", "failed"]),
  message: Schema.String,
}) {}
