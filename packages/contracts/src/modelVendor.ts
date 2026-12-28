import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

/** Companies whose models run in Claude Code through their own Anthropic-compatible endpoint. */
export const ModelVendorId = Schema.Literals(["openrouter", "deepseek", "opencode"]);
export type ModelVendorId = typeof ModelVendorId.Type;

export const isModelVendorId = Schema.is(ModelVendorId);

export interface ModelVendor {
  readonly id: ModelVendorId;
  readonly label: string;
  /** What Claude Code gets as ANTHROPIC_BASE_URL. The key goes to this host only. */
  readonly baseUrl: string;
  readonly keysUrl: string;
  readonly creditUrl: string;
}

export const MODEL_VENDORS: Readonly<Record<ModelVendorId, ModelVendor>> = {
  openrouter: {
    id: "openrouter",
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api",
    keysUrl: "https://openrouter.ai/settings/keys",
    creditUrl: "https://openrouter.ai/settings/credits",
  },
  opencode: {
    id: "opencode",
    label: "OpenCode models",
    baseUrl: "https://opencode.ai/inference/anthropic",
    keysUrl: "https://opencode.ai/docs/console/api/#personal-api-keys",
    creditUrl: "https://opencode.ai/console/billing",
  },
  deepseek: {
    id: "deepseek",
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com/anthropic",
    keysUrl: "https://platform.deepseek.com/api_keys",
    creditUrl: "https://platform.deepseek.com/top_up",
  },
};

export const OpenCodePlan = Schema.Literals(["go", "credits"]);
export type OpenCodePlan = typeof OpenCodePlan.Type;
export const isOpenCodePlan = Schema.is(OpenCodePlan);

export const OPENCODE_FLASH = "deepseek-v4.1-flash";
export const OPENCODE_REGION_HELP =
  "For DeepSeek V4.1 Flash and V4 Pro on Go, open OpenCode Settings, Privacy, Regions and select Global.";

export const modelVendorBaseUrl = (vendor: ModelVendorId, plan?: OpenCodePlan) =>
  vendor === "opencode" && plan === "go"
    ? "https://opencode.ai/inference/go/anthropic"
    : MODEL_VENDORS[vendor].baseUrl;

/** A model as its vendor's list describes it. What the list leaves out is absent. */
export const ModelVendorModel = Schema.Struct({
  slug: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  contextWindowTokens: Schema.optionalKey(Schema.Number),
  /** US dollars per million tokens. */
  inputPrice: Schema.optionalKey(Schema.Number),
  outputPrice: Schema.optionalKey(Schema.Number),
  efforts: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  defaultEffort: Schema.optionalKey(TrimmedNonEmptyString),
});
export type ModelVendorModel = typeof ModelVendorModel.Type;

const ModelVendorAccount = {
  vendor: ModelVendorId,
  /** An instance already added, whose saved key is used unless another is given. */
  instanceId: Schema.optionalKey(ProviderInstanceId),
  key: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(4096))),
  /** The state of a finished OpenRouter sign-in, whose key never leaves the environment. */
  signIn: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
};

export const CheckModelVendorInput = Schema.Struct(ModelVendorAccount);
export type CheckModelVendorInput = typeof CheckModelVendorInput.Type;

export const ModelVendorKeyStatus = Schema.Literals([
  "ok",
  "noCredit",
  "wrongKey",
  "unreachable",
  "goLimit",
  "region",
]);
export type ModelVendorKeyStatus = typeof ModelVendorKeyStatus.Type;

export const CheckModelVendorResult = Schema.Struct({
  status: ModelVendorKeyStatus,
  models: Schema.Array(ModelVendorModel),
  plan: Schema.optionalKey(OpenCodePlan),
  plans: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        plan: OpenCodePlan,
        models: Schema.Array(ModelVendorModel),
      }),
    ),
  ),
});
export type CheckModelVendorResult = typeof CheckModelVendorResult.Type;

export const SaveModelVendorInput = Schema.Struct({
  ...ModelVendorAccount,
  plan: Schema.optionalKey(OpenCodePlan),
  confirmPlanChange: Schema.optionalKey(Schema.Boolean),
  /** The picked models' slugs. The first is what new chats start on. */
  models: Schema.NonEmptyArray(TrimmedNonEmptyString),
});
export type SaveModelVendorInput = typeof SaveModelVendorInput.Type;

export const SaveModelVendorResult = Schema.Struct({ instanceId: ProviderInstanceId });
export type SaveModelVendorResult = typeof SaveModelVendorResult.Type;

export class ModelVendorError extends Schema.TaggedError<ModelVendorError>()("ModelVendorError", {
  reason: Schema.Literals([
    "noKey",
    "wrongKey",
    "unreachable",
    "unknownInstance",
    "notSaved",
    "noCredit",
    "goLimit",
    "region",
  ]),
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}
