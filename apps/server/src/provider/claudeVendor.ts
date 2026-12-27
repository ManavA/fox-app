import {
  MODEL_VENDORS,
  type ModelVendorId,
  type ModelVendorModel,
} from "@t3tools/contracts/modelVendor";
import type { ClaudeSettings } from "@t3tools/contracts/settings";
import { readCustomModelEntries } from "@t3tools/shared/model";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Schema from "effect/Schema";

import type { ClaudeCatalogModel, ClaudeModelCatalog } from "./ClaudeModelCatalog.ts";

type VendorSettings = Pick<ClaudeSettings, "vendor" | "vendorModels">;

const KEY_VARIABLE = "ANTHROPIC_AUTH_TOKEN";
/** Set per chat, from its model. */
export const CONTEXT_VARIABLE = "CLAUDE_CODE_MAX_CONTEXT_TOKENS";
// Everything that names another endpoint, account or model.
const ROUTING_VARIABLE = new RegExp(
  `^(?:ANTHROPIC_|CLAUDE_CODE_(?:${[
    "USE_(?!POWERSHELL)",
    "SKIP_[A-Z_]*_AUTH$",
    "OAUTH_",
    "SUBAGENT_MODEL",
    "MAX_CONTEXT_TOKENS$",
    "PROVIDER_MANAGED_BY_HOST$",
  ].join("|")}))`,
  "iu",
);
// Versions before this let a project's settings redirect the key.
const MIN_CLAUDE_VERSION = "2.1.222";
const LARGE_CONTEXT_TOKENS = 1_000_000;
const EFFORT_LABELS: Readonly<Record<string, string>> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
};

const isLarge = (model: ModelVendorModel) =>
  (model.contextWindowTokens ?? 0) >= LARGE_CONTEXT_TOKENS;

/** Claude Code reads `[1m]` as a one million token window and leaves it out of requests. */
const claudeModelId = (model: ModelVendorModel) =>
  isLarge(model) ? `${model.slug}[1m]` : model.slug;

/** The host's own Claude or Anthropic credentials must never reach a vendor. */
export function withoutClaudeRouting(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(environment).filter(([name]) => !ROUTING_VARIABLE.test(name)),
  );
}

/** The host's names that {@link withoutClaudeRouting} drops, for a process that inherits the rest. */
export const claudeRoutingNames = (environment: NodeJS.ProcessEnv): ReadonlyArray<string> =>
  Object.keys(environment).filter((name) => ROUTING_VARIABLE.test(name));

/** DeepSeek lists no prices; Flash is its cheaper line. */
function cheapestModel(vendor: ModelVendorId, models: ReadonlyArray<ModelVendorModel>) {
  const price = (model: ModelVendorModel | undefined) =>
    model?.inputPrice ??
    (vendor === "deepseek" && model?.slug.startsWith("deepseek-flash") ? 0 : Infinity);
  return models.reduce<ModelVendorModel | undefined>(
    (best, model) => (best === undefined || price(model) < price(best) ? model : best),
    undefined,
  );
}

/** The models Claude Code uses on its own: the opus/sonnet/haiku aliases and subagents. */
function roleVariables(vendor: ModelVendorId, models: ReadonlyArray<ModelVendorModel>) {
  if (vendor === "deepseek") {
    // From DeepSeek's Claude Code guide.
    const main = "deepseek-flash[1m]";
    return {
      ANTHROPIC_DEFAULT_FABLE_MODEL: main,
      ANTHROPIC_DEFAULT_OPUS_MODEL: main,
      ANTHROPIC_DEFAULT_SONNET_MODEL: main,
      ANTHROPIC_DEFAULT_HAIKU_MODEL: "deepseek-flash",
      CLAUDE_CODE_SUBAGENT_MODEL: "deepseek-flash",
      CLAUDE_CODE_AUTO_COMPACT_WINDOW: "786432",
    };
  }
  const [first] = models;
  if (first === undefined) return {};
  const cheapest = cheapestModel(vendor, models);
  const main = claudeModelId(first);
  // Only picked models, so nothing is billed on one the person never chose. Subagents without a
  // model of their own follow the chat's.
  return {
    ANTHROPIC_DEFAULT_FABLE_MODEL: main,
    ANTHROPIC_DEFAULT_OPUS_MODEL: main,
    ANTHROPIC_DEFAULT_SONNET_MODEL: main,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: claudeModelId(cheapest ?? first),
  };
}

/**
 * Pins Claude Code to the vendor's endpoint. `environment` holds only the instance's own key by
 * now; its other routing variables are dropped, so no saved value can redirect the key.
 */
export function vendorClaudeEnvironment(
  settings: VendorSettings & { readonly vendor: ModelVendorId },
  environment: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  return {
    ...roleVariables(settings.vendor, settings.vendorModels ?? []),
    ...withoutClaudeRouting(environment),
    ANTHROPIC_BASE_URL: MODEL_VENDORS[settings.vendor].baseUrl,
    [KEY_VARIABLE]: environment[KEY_VARIABLE] ?? "",
    // Empty, or Claude Code may fall back to a direct Anthropic sign-in.
    ANTHROPIC_API_KEY: "",
    // Makes Claude Code ignore endpoints and credentials in every settings file, a project's too.
    CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: "1",
    // Otherwise Claude Code also calls api.anthropic.com as it starts.
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  };
}

function catalogModel(
  model: ModelVendorModel,
  isDefault: boolean,
  writesTitles: boolean,
): ClaudeCatalogModel {
  const { contextWindowTokens, inputPrice, outputPrice } = model;
  const efforts = (model.efforts ?? []).filter((effort) => effort in EFFORT_LABELS);
  // Claude Code asks for high when nothing is picked.
  const defaultEffort = [model.defaultEffort, "high"].find(
    (effort) => effort !== undefined && efforts.includes(effort),
  );
  return {
    model: {
      slug: model.slug,
      name: model.name,
      isCustom: false,
      ...(isDefault ? { isDefault } : {}),
      ...(writesTitles ? {} : { supportsTextGeneration: false }),
      ...(contextWindowTokens === undefined ? {} : { contextWindowTokens }),
      ...(inputPrice === undefined ? {} : { inputPrice }),
      ...(outputPrice === undefined ? {} : { outputPrice }),
      capabilities: {
        optionDescriptors:
          efforts.length === 0
            ? []
            : [
                {
                  id: "effort",
                  label: "Reasoning",
                  type: "select",
                  options: [
                    ...(defaultEffort === undefined
                      ? [{ id: "default", label: "Default", isDefault: true }]
                      : []),
                    ...efforts.map((id) => ({
                      id,
                      label: EFFORT_LABELS[id]!,
                      ...(id === defaultEffort ? { isDefault: true } : {}),
                    })),
                  ],
                },
              ],
      },
    },
    runtime: {
      // "default" is not an effort, so nothing is asked of Claude Code.
      effortMap: { default: null },
      ...(model.contextWindowTokens === undefined
        ? {}
        : { fixedContextWindowTokens: model.contextWindowTokens }),
    },
    compatibility: { minVersion: MIN_CLAUDE_VERSION },
    ...(isLarge(model) ? { apiModel: claudeModelId(model) } : {}),
    // Claude Code assumes a million tokens for a model it doesn't know, and would overfill it.
    ...(model.contextWindowTokens !== undefined && !isLarge(model)
      ? { maxContextTokens: model.contextWindowTokens }
      : {}),
  };
}

/** A vendor's instance offers the picked models and none of Claude's own. */
export const vendorModelCatalog = (
  vendor: ModelVendorId,
  models: ReadonlyArray<ModelVendorModel>,
): ClaudeModelCatalog => {
  const cheapest = cheapestModel(vendor, models);
  return {
    models: models.map((model, index) => catalogModel(model, index === 0, model === cheapest)),
  };
};

export const vendorKeyRejected = (vendor: ModelVendorId) => {
  const { label } = MODEL_VENDORS[vendor];
  return `${label} didn't accept the key. Open Settings → Providers → ${label} and enter a new one.`;
};

/** Why a vendor refused a request, in plain words, or undefined when its own text says it best. */
export function vendorFailureMessage(
  vendor: ModelVendorId,
  status: number | null | undefined,
): string | undefined {
  const { label, creditUrl } = MODEL_VENDORS[vendor];
  switch (status) {
    case 401:
      return vendorKeyRejected(vendor);
    case 402:
      return `Your ${label} account has no credit left. Add credit at ${creditUrl}, then send the message again.`;
    case 429:
      return `${label} is getting too many requests. Wait a moment, then send the message again.`;
    default:
      return undefined;
  }
}

/** Fox started nothing, so the vendor got neither a key nor a prompt. */
export class VendorTurnRefusedError extends Schema.TaggedError<VendorTurnRefusedError>()(
  "VendorTurnRefusedError",
  { message: Schema.String },
) {}

/** Why this Claude Code can't be trusted with a vendor's key, or undefined when it can. */
export function vendorVersionProblem(
  vendor: ModelVendorId,
  version: string | null,
): string | undefined {
  const { label } = MODEL_VENDORS[vendor];
  if (version === null) {
    return `Fox can't read the version of Claude Code. ${label} needs v${MIN_CLAUDE_VERSION} or newer. Update Claude Code, then try again.`;
  }
  return compareSemverVersions(version, MIN_CLAUDE_VERSION) < 0
    ? `Claude Code v${version} is too old for ${label}, which needs v${MIN_CLAUDE_VERSION} or newer. Update Claude Code, then try again.`
    : undefined;
}

/** A model nobody picked, such as Claude's own default, would be billed without a choice. */
export function vendorModelProblem(
  settings: VendorSettings & Pick<ClaudeSettings, "customModels">,
  model: string,
): string | undefined {
  const { vendor, vendorModels = [], customModels } = settings;
  if (
    vendor === undefined ||
    vendorModels.some(({ slug }) => slug === model) ||
    readCustomModelEntries(customModels).some(({ slug }) => slug === model)
  ) {
    return undefined;
  }
  return `${model} isn't one of your ${MODEL_VENDORS[vendor].label} models. Pick one in the chat's model menu, then send the message again.`;
}
