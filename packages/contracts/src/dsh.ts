import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

/** The instance to set up; without one, the dsh already added, if there is one. */
const DshInstance = { instanceId: Schema.optionalKey(ProviderInstanceId) };

export const CheckDshInput = Schema.Struct(DshInstance);
export type CheckDshInput = typeof CheckDshInput.Type;

export const DshInstallStatus = Schema.Literals(["ok", "notInstalled", "tooOld", "notStarting"]);
export type DshInstallStatus = typeof DshInstallStatus.Type;

export const CheckDshResult = Schema.Struct({
  status: DshInstallStatus,
  version: Schema.optionalKey(TrimmedNonEmptyString),
  /** The dsh already in the settings, however it was added. */
  instanceId: Schema.optionalKey(ProviderInstanceId),
  hasKey: Schema.Boolean,
  hasAccount: Schema.optionalKey(Schema.Boolean),
});
export type CheckDshResult = typeof CheckDshResult.Type;

export const SaveDshInput = Schema.Struct({
  ...DshInstance,
  installedOnly: Schema.optionalKey(Schema.Boolean),
  /** Left out to keep the key that Fox or dsh already has. */
  key: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(4096))),
});
export type SaveDshInput = typeof SaveDshInput.Type;

export const SaveDshResult = Schema.Struct({
  instanceId: ProviderInstanceId,
  /** The key works, but its account can't pay for an answer yet. */
  noCredit: Schema.Boolean,
});
export type SaveDshResult = typeof SaveDshResult.Type;
