import {
  isManagedDriverAllowed,
  type ManagedPolicySummary,
} from "@t3tools/contracts/managedPolicy";
import {
  isModelVendorId,
  MODEL_VENDORS,
  type ModelVendor,
  type ModelVendorError,
  type ModelVendorId,
  type ModelVendorModel,
  OPENCODE_FLASH,
  isOpenCodePlan,
  type OpenCodePlan,
  type SaveModelVendorInput,
} from "@t3tools/contracts/modelVendor";
import {
  ProviderDriverKind,
  type ProviderInstanceConfig,
} from "@t3tools/contracts/providerInstance";
import type { ServerConfig } from "@t3tools/contracts/server";
import { type M, mSource, msg } from "gt-i18n";

import { readProviderConfigText } from "./providerInstanceSettings.ts";

const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");

/** Rows drawn before a search narrows a list of hundreds. */
export const MODEL_VENDOR_ROW_LIMIT = 50;

/** The vendors an environment can add; none on a server that predates them. */
export const offeredModelVendors = (
  config: Pick<ServerConfig, "modelVendors" | "supportedModelVendors"> | null | undefined,
  policy: ManagedPolicySummary | undefined,
): ReadonlyArray<ModelVendor> =>
  isManagedDriverAllowed(policy, CLAUDE_DRIVER)
    ? (
        config?.supportedModelVendors ??
        (config?.modelVendors === true ? (["openrouter", "deepseek"] as const) : [])
      ).map((id) => MODEL_VENDORS[id])
    : [];

/** The vendor whose models an instance runs, or undefined for a driver's own. */
export function instanceModelVendor(
  instance: Pick<ProviderInstanceConfig, "config">,
): ModelVendorId | undefined {
  const vendor = readProviderConfigText(instance.config, "vendor");
  return isModelVendorId(vendor) ? vendor : undefined;
}

/** The slugs an instance offers now, the one new chats start on first. */
export function instanceVendorModels(
  instance: Pick<ProviderInstanceConfig, "config">,
): ReadonlyArray<string> {
  const models = (instance.config as { readonly vendorModels?: unknown } | undefined)?.vendorModels;
  return Array.isArray(models)
    ? models.flatMap((model: { readonly slug?: unknown }) =>
        typeof model?.slug === "string" ? [model.slug] : [],
      )
    : [];
}

/** Models whose name or slug has every typed word. */
export function searchVendorModels(
  models: ReadonlyArray<ModelVendorModel>,
  query: string,
): ReadonlyArray<ModelVendorModel> {
  const words = query.toLowerCase().split(/\s+/u).filter(Boolean);
  if (words.length === 0) return models;
  return models.filter((model) => {
    const text = `${model.name} ${model.slug}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** Puts the models an instance already offers on top, so they aren't lost in a long list. */
export const withPickedFirst = (
  models: ReadonlyArray<ModelVendorModel>,
  picked: ReadonlyArray<string>,
): ReadonlyArray<ModelVendorModel> => [
  ...models.filter(({ slug }) => picked.includes(slug)),
  ...models.filter(({ slug }) => !picked.includes(slug)),
];

export const toggleVendorModel = (
  picked: ReadonlyArray<string>,
  slug: string,
): ReadonlyArray<string> =>
  picked.includes(slug) ? picked.filter((candidate) => candidate !== slug) : [...picked, slug];

/** What to start with: the saved models still on offer, or all of a list short enough to be one. */
export function initialVendorModels(
  models: ReadonlyArray<ModelVendorModel>,
  saved: ReadonlyArray<string>,
  plan?: OpenCodePlan,
): ReadonlyArray<string> {
  const kept = saved.filter((slug) => models.some((model) => model.slug === slug));
  if (kept.length > 0) return kept;
  if (models.length <= 4) return models.map(({ slug }) => slug);
  return plan !== undefined && models.some(({ slug }) => slug === OPENCODE_FLASH)
    ? [OPENCODE_FLASH]
    : [];
}

export const isPickedModels = (
  picked: ReadonlyArray<string>,
): picked is SaveModelVendorInput["models"] => picked.length > 0;

const compact = (locale: string | undefined, value: number) =>
  new Intl.NumberFormat(locale, {
    notation: "compact",
    maximumFractionDigits: value < 1_000_000 ? 0 : 1,
  }).format(value);

const dollars = (locale: string | undefined, value: number) =>
  new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: value !== 0 && value < 0.1 ? 4 : 2,
  }).format(value);

/** How much a model can read and what it costs, as far as its vendor's list says. */
export function vendorModelDetail(
  {
    contextWindowTokens,
    inputPrice,
    outputPrice,
  }: {
    readonly contextWindowTokens?: number | undefined;
    readonly inputPrice?: number | undefined;
    readonly outputPrice?: number | undefined;
  },
  locale: string | undefined,
  resolve: M = mSource,
  plan?: OpenCodePlan,
): string {
  const parts: string[] = [];
  if (contextWindowTokens !== undefined) {
    parts.push(resolve(msg`${{ size: compact(locale, contextWindowTokens) }} context`));
  }
  if (plan === "go") {
    parts.push(resolve(msg`Included in Go`));
  } else if (inputPrice === 0 && outputPrice === 0) {
    parts.push(resolve(msg({ context: "a model that costs nothing" })`Free`));
  } else if (inputPrice !== undefined && outputPrice !== undefined) {
    parts.push(
      resolve(
        msg`${{ input: dollars(locale, inputPrice) }} in, ${{ output: dollars(locale, outputPrice) }} out per million tokens`,
      ),
    );
  }
  return parts.join(" · ");
}

export function instanceOpenCodePlan(
  instance: Pick<ProviderInstanceConfig, "config">,
): OpenCodePlan | undefined {
  const plan = readProviderConfigText(instance.config, "vendorPlan");
  return isOpenCodePlan(plan) ? plan : undefined;
}

export function openCodePlanLabel(plan: OpenCodePlan, resolve: M = mSource): string {
  return plan === "go" ? resolve(msg`Go subscription`) : resolve(msg`Pay as you go`);
}

export function openCodeRegionHelp(resolve: M = mSource): string {
  return resolve(
    msg`For DeepSeek V4.1 Flash and V4 Pro on Go, open OpenCode Settings, Privacy, Regions and select Global.`,
  );
}

/** Why a key can't be used, in plain words. */
export function modelVendorProblem(
  vendor: ModelVendorId,
  reason: ModelVendorError["reason"],
  resolve: M = mSource,
): string {
  const { label } = MODEL_VENDORS[vendor];
  switch (reason) {
    case "wrongKey":
      return resolve(
        msg`${{ vendor: label }} didn't accept this key. Copy it again and paste the whole key.`,
      );
    case "unreachable":
      return resolve(
        msg`Couldn't reach ${{ vendor: label }}. Check your internet connection and try again.`,
      );
    case "noKey":
      return resolve(msg`Enter your ${{ vendor: label }} key.`);
    case "unknownInstance":
      return resolve(msg`This ${{ vendor: label }} provider was removed. Add it again.`);
    case "noCredit":
      return resolve(
        msg`Your OpenCode account has no credit. Add credit in OpenCode Console and try again.`,
      );
    case "goLimit":
      return resolve(
        msg`Your OpenCode Go limit was reached. Check your usage in OpenCode Console.`,
      );
    case "region":
      return openCodeRegionHelp(resolve);
    case "notSaved":
      return resolve(msg`Couldn't save ${{ vendor: label }}. Try again.`);
  }
}
