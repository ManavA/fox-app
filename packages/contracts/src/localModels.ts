import * as Schema from "effect/Schema";
import { NonNegativeInt } from "./baseSchemas.ts";

export const LocalModelPlatform = Schema.Literals(["apple-silicon", "linux-graphics"]);
export type LocalModelPlatform = typeof LocalModelPlatform.Type;

export const LocalModelFileRole = Schema.Literals(["weights", "projector"]);
export type LocalModelFileRole = typeof LocalModelFileRole.Type;

export const LocalModelFile = Schema.Struct({
  name: Schema.String,
  role: LocalModelFileRole,
  bytes: NonNegativeInt,
  sha256: Schema.String,
});
export type LocalModelFile = typeof LocalModelFile.Type;

export const LocalModel = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  purpose: Schema.String,
  quantization: Schema.String,
  license: Schema.String,
  source: Schema.String,
  revision: Schema.String,
  files: Schema.Array(LocalModelFile),
  minimumMemoryBytes: NonNegativeInt,
  platforms: Schema.Array(LocalModelPlatform),
  ready: Schema.Boolean,
  unavailableReason: Schema.NullOr(Schema.String),
});
export type LocalModel = typeof LocalModel.Type;

export const LocalModelHardware = Schema.Struct({
  platform: Schema.Literals(["apple-silicon", "linux-graphics", "unsupported"]),
  chip: Schema.NullOr(Schema.String),
  memoryBytes: Schema.NullOr(NonNegativeInt),
  systemMemoryBytes: Schema.optionalKey(NonNegativeInt),
  freeMemoryBytes: Schema.optionalKey(NonNegativeInt),
  gpuName: Schema.optionalKey(Schema.String),
  gpuDiagnostic: Schema.optionalKey(Schema.String),
  diskBytes: Schema.NullOr(NonNegativeInt),
});
export type LocalModelHardware = typeof LocalModelHardware.Type;

export const LocalModelFit = Schema.Struct({
  compatible: Schema.Boolean,
  rating: Schema.Literals(["fits", "tight", "does-not-fit"]),
  requiredMemoryBytes: NonNegativeInt,
  memoryBudgetBytes: Schema.NullOr(NonNegativeInt),
  requiredDiskBytes: NonNegativeInt,
  reason: Schema.NullOr(Schema.String),
});
export type LocalModelFit = typeof LocalModelFit.Type;

export const LocalModelDownloadStatus = Schema.Struct({
  modelId: Schema.String,
  state: Schema.Literals([
    "not-installed",
    "downloading",
    "checking",
    "paused",
    "installed",
    "failed",
  ]),
  downloadedBytes: NonNegativeInt,
  totalBytes: NonNegativeInt,
  inUse: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
});
export type LocalModelDownloadStatus = typeof LocalModelDownloadStatus.Type;

export const LocalModelTrialScore = Schema.Struct({
  right: NonNegativeInt,
  wrong: NonNegativeInt,
  unsure: NonNegativeInt,
  harmful: NonNegativeInt,
  modelCalls: NonNegativeInt,
  medianMs: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
});

export const LocalModelTrialResult = Schema.Struct({
  modelId: Schema.optionalKey(Schema.String),
  fingerprint: Schema.String,
  rules: LocalModelTrialScore,
  model: LocalModelTrialScore,
  heldOut: Schema.Struct({ rules: LocalModelTrialScore, model: LocalModelTrialScore }),
  enabledByTrial: Schema.Boolean,
  at: NonNegativeInt,
});
