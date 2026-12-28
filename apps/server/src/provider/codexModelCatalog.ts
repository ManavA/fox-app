import { PREFERRED_DEFAULT_CODEX_MODELS } from "@t3tools/contracts/model";
import { TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import type {
  ServerProviderModel,
  ServerProviderUpdateRequiredModel,
} from "@t3tools/contracts/server";
import * as ModelCatalog from "@t3tools/provider-core/server/ModelCatalog";
import type { ServerProviderDraft } from "@t3tools/provider-core/server/snapshotProbe";
import { codexModelFamily } from "@t3tools/shared/model";
import { compareSemverVersions, parseSemver } from "@t3tools/shared/semver";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const CODEX_MATCHING: ModelCatalog.CatalogMatching = { family: codexModelFamily };

const CodexModelAdapter = Schema.Struct({
  codex: Schema.optional(Schema.Struct({ minVersion: Schema.optional(TrimmedNonEmptyString) })),
});
const decodeCodexModelAdapter = Schema.decodeUnknownOption(CodexModelAdapter);

export function applyPreferredCodexDefaultModel(
  models: ReadonlyArray<ServerProviderModel>,
): ReadonlyArray<ServerProviderModel> {
  const available = models.filter((model) => !model.isCustom);
  const versionOrder = new Intl.Collator("en", { numeric: true });
  let preferredSlug: string | undefined;
  for (const preference of PREFERRED_DEFAULT_CODEX_MODELS) {
    preferredSlug =
      typeof preference === "string"
        ? available.find((model) => codexModelFamily(model.slug) === preference)?.slug
        : available
            .filter((model) => preference.test(codexModelFamily(model.slug)))
            .sort((left, right) =>
              versionOrder.compare(
                codexModelFamily(right.slug).slice(0, -4),
                codexModelFamily(left.slug).slice(0, -4),
              ),
            )[0]?.slug;
    if (preferredSlug) break;
  }
  if (!preferredSlug) {
    return models;
  }
  return models.map((model) => {
    if (model.slug === preferredSlug) {
      return model.isDefault ? model : { ...model, isDefault: true };
    }
    if (!model.isDefault) {
      return model;
    }
    const { isDefault: _isDefault, ...rest } = model;
    return rest;
  });
}

/** Codex catalogs omit models released after the installed CLI. */
function codexUpdateRequiredModels(
  catalog: ModelCatalog.ProviderCatalog | undefined,
  draft: ServerProviderDraft,
): ReadonlyArray<ServerProviderUpdateRequiredModel> {
  const version = draft.version?.replace(/^v/, "");
  if (!catalog || !version || parseSemver(version) === null) return [];
  const discovered = new Set(draft.models.map((model) => codexModelFamily(model.slug)));
  return catalog.models.flatMap((entry) => {
    if (entry.status !== "current" || discovered.has(codexModelFamily(entry.slug))) return [];
    const minVersion = Option.getOrUndefined(decodeCodexModelAdapter(entry.adapter ?? {}))?.codex
      ?.minVersion;
    if (!minVersion || parseSemver(minVersion) === null) return [];
    if (compareSemverVersions(version, minVersion) >= 0) return [];
    return [
      {
        slug: entry.slug,
        name: entry.name,
        ...(entry.badge ? { badge: entry.badge } : {}),
        minVersion,
      },
    ];
  });
}

export function applyCodexModelCatalog(
  draft: ServerProviderDraft,
  catalog: ModelCatalog.ProviderCatalog | undefined,
): ServerProviderDraft {
  const updateRequiredModels = codexUpdateRequiredModels(catalog, draft);
  const classified = ModelCatalog.classifyCatalogModels(draft.models, catalog, CODEX_MATCHING);
  const preferred = applyPreferredCodexDefaultModel(classified);
  const { updateRequiredModels: _previous, ...rest } = draft;
  return {
    ...rest,
    models:
      preferred === classified
        ? ModelCatalog.applyCatalogDefault(classified, catalog, CODEX_MATCHING)
        : preferred,
    ...(updateRequiredModels.length > 0 ? { updateRequiredModels } : {}),
  };
}
