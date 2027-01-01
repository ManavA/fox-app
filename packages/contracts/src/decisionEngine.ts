import * as Schema from "effect/Schema";
import { NonNegativeInt } from "./baseSchemas.ts";
import {
  LocalModel,
  LocalModelDownloadStatus,
  LocalModelFit,
  LocalModelHardware,
  LocalModelTrialResult,
  LocalModelTrialScore,
} from "./localModels.ts";

export const DecisionKind = Schema.Literals(["worker-question", "lesson-relevance", "check-focus"]);
export type DecisionKind = typeof DecisionKind.Type;
export const decisionKinds = DecisionKind.literals;
const confidence = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }));
const by = Schema.Literals(["rules", "model", "fallback"]);

export const DecisionRequest = Schema.Struct({
  kind: DecisionKind,
  state: Schema.Record(Schema.String, Schema.String),
  options: Schema.Array(Schema.String).check(Schema.isMinLength(2), Schema.isMaxLength(8)),
  fallback: Schema.String,
});
export type DecisionRequest = typeof DecisionRequest.Type;

export const DecisionAnswer = Schema.Struct({ choice: Schema.String, confidence, by });
export type DecisionAnswer = typeof DecisionAnswer.Type;

const DecisionMode = Schema.Literals(["auto", "on", "off"]);
export const DecisionSettings = Schema.Struct({
  enabled: Schema.Boolean,
  modelId: Schema.NullOr(Schema.String),
  programPath: Schema.NullOr(Schema.String),
  kinds: Schema.Record(DecisionKind, DecisionMode),
});
export type DecisionSettings = typeof DecisionSettings.Type;

export type DecisionTrialScore = typeof LocalModelTrialScore.Type;

export const DecisionTrial = Schema.Struct({
  ...LocalModelTrialResult.fields,
  kind: DecisionKind,
});
export type DecisionTrial = typeof DecisionTrial.Type;

/** Why a model did not start, for clients that word it themselves. */
export const LocalModelStartProblem = Schema.Union([
  Schema.Struct({
    reason: Schema.Literal("low-memory"),
    neededBytes: NonNegativeInt,
    freeBytes: NonNegativeInt,
  }),
  Schema.Struct({ reason: Schema.Literal("failed") }),
]);
export type LocalModelStartProblem = typeof LocalModelStartProblem.Type;

export const DecisionStatus = Schema.Struct({
  canManage: Schema.Boolean,
  trialError: Schema.NullOr(Schema.String),
  /** Set with `trialError` when the trial's model did not start. */
  trialStartProblem: Schema.optionalKey(LocalModelStartProblem),
  settings: DecisionSettings,
  hardware: LocalModelHardware,
  models: Schema.Array(
    Schema.Struct({
      entry: LocalModel,
      fit: LocalModelFit,
      download: LocalModelDownloadStatus,
    }),
  ),
  runner: Schema.Literals(["missing", "stopped", "starting", "running", "low-memory", "failed"]),
  runnerDownloadBytes: Schema.optionalKey(NonNegativeInt),
  trialRunning: Schema.Boolean,
  trials: Schema.Array(DecisionTrial),
  recent: Schema.Array(Schema.Struct({ kind: DecisionKind, by, confidence, at: Schema.Int })),
});
export type DecisionStatus = typeof DecisionStatus.Type;

export const DecisionAction = Schema.Union([
  Schema.Struct({
    action: Schema.Literals(["download", "cancel", "remove", "try", "model-off"]),
    modelId: Schema.String,
  }),
  Schema.Struct({
    action: Schema.Literal("select"),
    modelId: Schema.String,
    force: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({ action: Schema.Literal("enabled"), enabled: Schema.Boolean }),
  Schema.Struct({ action: Schema.Literal("kind"), kind: DecisionKind, mode: DecisionMode }),
  Schema.Struct({ action: Schema.Literal("program"), programPath: Schema.NullOr(Schema.String) }),
]);
export type DecisionAction = typeof DecisionAction.Type;

export class DecisionSettingsError extends Schema.TaggedError<DecisionSettingsError>()(
  "DecisionSettingsError",
  { message: Schema.String },
) {}
