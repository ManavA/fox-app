import { type ModelVendorModel, OPENCODE_FLASH } from "@t3tools/contracts/modelVendor";
import * as Schema from "effect/Schema";

const TokenPrice = Schema.Struct({ price: Schema.optionalKey(Schema.Number) });
const ConsoleProvider = Schema.Struct({
  models: Schema.Record(
    Schema.String,
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      type: Schema.String,
      limit: Schema.optionalKey(Schema.Struct({ context: Schema.optionalKey(Schema.Number) })),
      cost: Schema.optionalKey(
        Schema.Struct({
          text: Schema.optionalKey(
            Schema.Struct({
              input: Schema.optionalKey(TokenPrice),
              output: Schema.optionalKey(TokenPrice),
            }),
          ),
        }),
      ),
      capabilities: Schema.optionalKey(
        Schema.Struct({
          tools: Schema.optionalKey(
            Schema.Struct({ supported: Schema.optionalKey(Schema.Boolean) }),
          ),
          reasoning: Schema.optionalKey(
            Schema.Struct({
              effort: Schema.optionalKey(Schema.Array(Schema.String)),
            }),
          ),
        }),
      ),
    }),
  ),
});

export const OpenCodeCatalog = Schema.Struct({
  opencode: Schema.optionalKey(ConsoleProvider),
  "opencode-go": Schema.optionalKey(ConsoleProvider),
});

export function listOpenCodePlans(catalog: typeof OpenCodeCatalog.Type) {
  const providers = [
    ["go", catalog["opencode-go"]],
    ["credits", catalog.opencode],
  ] as const;
  return providers.flatMap(([plan, provider]) =>
    provider === undefined ? [] : [{ plan, models: listModels(provider) }],
  );
}

function listModels(provider: typeof ConsoleProvider.Type) {
  return Object.values(provider.models)
    .flatMap((model): ModelVendorModel[] => {
      const inputPrice = model.cost?.text?.input?.price;
      const outputPrice = model.cost?.text?.output?.price;
      if (
        model.type !== "chat" ||
        model.capabilities?.tools?.supported !== true ||
        (inputPrice === 0 && outputPrice === 0) ||
        model.id.endsWith("-free") ||
        model.id === "big-pickle"
      ) {
        return [];
      }
      const context = model.limit?.context;
      const efforts = model.capabilities?.reasoning?.effort;
      return [
        {
          slug: model.id,
          name: model.name,
          ...(context === undefined ? {} : { contextWindowTokens: context }),
          ...(inputPrice === undefined ? {} : { inputPrice }),
          ...(outputPrice === undefined ? {} : { outputPrice }),
          ...(efforts?.length ? { efforts } : {}),
          ...(model.id === OPENCODE_FLASH && efforts?.includes("high")
            ? { defaultEffort: "high" }
            : {}),
        },
      ];
    })
    .toSorted((a, b) => Number(b.slug === OPENCODE_FLASH) - Number(a.slug === OPENCODE_FLASH));
}

export function cheapestOpenCodeModel(models: ReadonlyArray<ModelVendorModel>) {
  const cost = (model: ModelVendorModel) =>
    (model.inputPrice ?? Infinity) + (model.outputPrice ?? Infinity);
  return models.reduce<ModelVendorModel | undefined>(
    (cheapest, model) =>
      cheapest === undefined || cost(model) < cost(cheapest) ? model : cheapest,
    undefined,
  );
}
