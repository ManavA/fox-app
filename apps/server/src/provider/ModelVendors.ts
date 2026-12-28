import {
  type CheckModelVendorInput,
  type CheckModelVendorResult,
  MODEL_VENDORS,
  modelVendorBaseUrl,
  OPENCODE_FLASH,
  OPENCODE_REGION_HELP,
  isOpenCodePlan,
  type OpenCodePlan,
  ModelVendorError,
  type ModelVendorId,
  type ModelVendorModel,
  type SaveModelVendorInput,
  type SaveModelVendorResult,
} from "@t3tools/contracts/modelVendor";
import {
  defaultInstanceIdForDriver,
  ProviderDriverKind,
  type ProviderInstanceConfig,
  ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Semaphore from "effect/Semaphore";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import * as SecretResolverLayer from "../secrets/SecretResolver.ts";
import { requireSettingsSecret } from "../secrets/settingsSecretValue.ts";
import * as ServerSettingsModule from "../serverSettings.ts";
import * as OpenRouterSignIn from "../speech/OpenRouterSignIn.ts";
import { cheapestOpenCodeModel, listOpenCodePlans, OpenCodeCatalog } from "./openCodeModels.ts";

const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
const KEY_VARIABLE = "ANTHROPIC_AUTH_TOKEN";
const REQUEST_TIMEOUT = Duration.seconds(20);

const OPENROUTER_API = "https://openrouter.ai/api/v1";
const DEEPSEEK_API = "https://api.deepseek.com";

const OptionalNumber = Schema.optionalKey(Schema.NullOr(Schema.Number));
const OptionalStrings = Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String)));

const OpenRouterModels = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      context_length: OptionalNumber,
      top_provider: Schema.optionalKey(
        Schema.NullOr(Schema.Struct({ context_length: OptionalNumber })),
      ),
      pricing: Schema.optionalKey(
        Schema.Struct({
          prompt: Schema.optionalKey(Schema.String),
          completion: Schema.optionalKey(Schema.String),
        }),
      ),
      supported_parameters: OptionalStrings,
      endpoints: OptionalStrings,
      architecture: Schema.optionalKey(Schema.Struct({ output_modalities: OptionalStrings })),
      expiration_date: Schema.optionalKey(Schema.NullOr(Schema.String)),
      reasoning: Schema.optionalKey(
        Schema.NullOr(
          Schema.Struct({
            supported_efforts: OptionalStrings,
            default_effort: Schema.optionalKey(Schema.NullOr(Schema.String)),
          }),
        ),
      ),
    }),
  ),
});
type OpenRouterModel = (typeof OpenRouterModels.Type)["data"][number];

const OpenRouterKey = Schema.Struct({ data: Schema.Struct({ limit_remaining: OptionalNumber }) });
const OpenRouterCredits = Schema.Struct({
  data: Schema.Struct({ total_credits: Schema.Number, total_usage: Schema.Number }),
});

const DeepSeekModels = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.optionalKey(Schema.NullOr(Schema.String)),
      context_window: OptionalNumber,
      effort: Schema.optionalKey(
        Schema.NullOr(
          Schema.Struct({
            supported_levels: OptionalStrings,
            default_level: Schema.optionalKey(Schema.NullOr(Schema.String)),
          }),
        ),
      ),
    }),
  ),
});
const DeepSeekBalance = Schema.Struct({ is_available: Schema.Boolean });

/** Adds companies whose models run in Claude Code: checks a key, lists models, saves both. */
export class ModelVendors extends Context.Service<
  ModelVendors,
  {
    /** Asks the vendor about the key once, and lists the models a chat can use. */
    readonly check: (
      input: CheckModelVendorInput,
    ) => Effect.Effect<CheckModelVendorResult, ModelVendorError>;
    readonly save: (
      input: SaveModelVendorInput,
    ) => Effect.Effect<SaveModelVendorResult, ModelVendorError>;
  }
>()("t3/provider/ModelVendors") {}

/** Prices are listed per token; negative ones mean the price varies. */
const pricePerMillion = (price: string | undefined) => {
  const value = price === undefined || price === "" ? Number.NaN : Number(price) * 1_000_000;
  return Number.isFinite(value) && value >= 0 ? Math.round(value * 10_000) / 10_000 : undefined;
};

const vendorModel = (model: {
  readonly slug: string;
  readonly name: string;
  readonly contextWindowTokens: number | null | undefined;
  readonly inputPrice?: number | undefined;
  readonly outputPrice?: number | undefined;
  readonly efforts: ReadonlyArray<string> | null | undefined;
  readonly defaultEffort: string | null | undefined;
}): ModelVendorModel => ({
  slug: model.slug,
  name: model.name.trim() || model.slug,
  ...(model.contextWindowTokens ? { contextWindowTokens: model.contextWindowTokens } : {}),
  ...(model.inputPrice === undefined ? {} : { inputPrice: model.inputPrice }),
  ...(model.outputPrice === undefined ? {} : { outputPrice: model.outputPrice }),
  ...(model.efforts?.length ? { efforts: model.efforts } : {}),
  ...(model.defaultEffort ? { defaultEffort: model.defaultEffort } : {}),
});

const runsInClaudeCode = (model: OpenRouterModel, now: number) =>
  (model.supported_parameters ?? []).includes("tools") &&
  (model.architecture?.output_modalities ?? ["text"]).includes("text") &&
  (model.endpoints ?? ["/api/v1/messages"]).includes("/api/v1/messages") &&
  !(model.expiration_date && Date.parse(model.expiration_date) <= now);

const make = Effect.gen(function* () {
  const saving = yield* Semaphore.make(1);
  const settingsService = yield* ServerSettingsModule.ServerSettingsService;
  const secrets = yield* SecretResolver.SecretResolver;
  const signIns = yield* OpenRouterSignIn.OpenRouterSignIn;
  const http = yield* HttpClient.HttpClient;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig.ServerConfig;

  const unreachable = (vendor: ModelVendorId) =>
    new ModelVendorError({
      reason: "unreachable",
      detail: `Couldn't reach ${MODEL_VENDORS[vendor].label}. Check your internet connection and try again.`,
    });

  /** A redirect fails instead of taking the key to another host. */
  const get = (vendor: ModelVendorId, url: string, key?: Redacted.Redacted<string>) =>
    http
      .execute(
        key === undefined
          ? HttpClientRequest.get(url)
          : HttpClientRequest.get(url).pipe(HttpClientRequest.bearerToken(key)),
      )
      .pipe(
        Effect.timeout(REQUEST_TIMEOUT),
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        // The cause can quote the request, key included.
        Effect.mapError(() => unreachable(vendor)),
      );

  const body =
    <S extends Schema.Constraint>(vendor: ModelVendorId, schema: S) =>
    (response: HttpClientResponse.HttpClientResponse) =>
      response.status === 200
        ? HttpClientResponse.schemaBodyJson(schema)(response).pipe(
            Effect.mapError(() => unreachable(vendor)),
          )
        : Effect.fail(unreachable(vendor));

  const checkOpenRouter = Effect.fn("ModelVendors.checkOpenRouter")(function* (
    key: Redacted.Redacted<string>,
  ) {
    const keyResponse = yield* get("openrouter", `${OPENROUTER_API}/key`, key);
    if (keyResponse.status === 401) return { status: "wrongKey" as const, models: [] };
    const { data: keyInfo } = yield* body("openrouter", OpenRouterKey)(keyResponse);
    const [credits, list] = yield* Effect.all(
      [
        // An organization's ordinary key may not read its credit; the key still works.
        get("openrouter", `${OPENROUTER_API}/credits`, key).pipe(
          Effect.flatMap(body("openrouter", OpenRouterCredits)),
          Effect.orElseSucceed(() => undefined),
        ),
        get("openrouter", `${OPENROUTER_API}/models?supported_parameters=tools`).pipe(
          Effect.flatMap(body("openrouter", OpenRouterModels)),
        ),
      ],
      { concurrency: "unbounded" },
    );
    const now = yield* Clock.currentTimeMillis;
    const empty =
      (typeof keyInfo.limit_remaining === "number" && keyInfo.limit_remaining <= 0) ||
      (credits !== undefined && credits.data.total_credits - credits.data.total_usage <= 0);
    return {
      status: empty ? ("noCredit" as const) : ("ok" as const),
      models: list.data
        .filter((model) => runsInClaudeCode(model, now))
        .map((model) =>
          vendorModel({
            slug: model.id,
            name: model.name,
            contextWindowTokens: model.top_provider?.context_length ?? model.context_length,
            inputPrice: pricePerMillion(model.pricing?.prompt),
            outputPrice: pricePerMillion(model.pricing?.completion),
            efforts: model.reasoning?.supported_efforts,
            defaultEffort: model.reasoning?.default_effort,
          }),
        ),
    };
  });

  const checkDeepSeek = Effect.fn("ModelVendors.checkDeepSeek")(function* (
    key: Redacted.Redacted<string>,
  ) {
    const balanceResponse = yield* get("deepseek", `${DEEPSEEK_API}/user/balance`, key);
    if (balanceResponse.status === 401) return { status: "wrongKey" as const, models: [] };
    const balance = yield* body("deepseek", DeepSeekBalance)(balanceResponse);
    const list = yield* get("deepseek", `${DEEPSEEK_API}/models`, key).pipe(
      Effect.flatMap(body("deepseek", DeepSeekModels)),
    );
    return {
      status: balance.is_available ? ("ok" as const) : ("noCredit" as const),
      models: list.data.map((model) =>
        vendorModel({
          slug: model.id,
          name: model.name ?? model.id,
          contextWindowTokens: model.context_window,
          efforts: model.effort?.supported_levels,
          defaultEffort: model.effort?.default_level,
        }),
      ),
    };
  });

  const checkOpenCode = Effect.fn("ModelVendors.checkOpenCode")(function* (
    key: Redacted.Redacted<string>,
    preferredPlan: OpenCodePlan | undefined,
  ): Effect.fn.Return<CheckModelVendorResult, ModelVendorError> {
    const response = yield* get("opencode", "https://opencode.ai/console/api/v1/models", key);
    switch (response.status) {
      case 401:
        return { status: "wrongKey", models: [] };
      case 402:
        return { status: "noCredit", models: [] };
      case 403: {
        const detail = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
        const status = /\b(?:privacy|region(?:s)?|global)\b/iu.test(detail) ? "region" : "wrongKey";
        return { status, models: [] };
      }
      case 429:
        return { status: "goLimit", models: [] };
    }
    const plans = listOpenCodePlans(yield* body("opencode", OpenCodeCatalog)(response));
    const usable = plans.filter(({ models }) => models.length > 0);
    const selected = usable.find(({ plan }) => plan === preferredPlan) ?? usable[0] ?? plans[0];
    if (selected === undefined) return { status: "noCredit", models: [] };
    return { status: "ok", ...selected, plans };
  });

  const checkKey = (
    vendor: ModelVendorId,
    key: Redacted.Redacted<string>,
    plan?: OpenCodePlan,
  ): Effect.Effect<CheckModelVendorResult, ModelVendorError> => {
    switch (vendor) {
      case "openrouter":
        return checkOpenRouter(key);
      case "deepseek":
        return checkDeepSeek(key);
      case "opencode":
        return checkOpenCode(key, plan);
    }
  };

  const savedPlan = (instance: ProviderInstanceConfig | undefined) => {
    const plan = (instance?.config as { vendorPlan?: unknown } | undefined)?.vendorPlan;
    return isOpenCodePlan(plan) ? plan : undefined;
  };

  const readSettings = settingsService.getSettings.pipe(
    Effect.tapError((error) =>
      Effect.logWarning("Couldn't read settings for a model vendor.", { errorTag: error._tag }),
    ),
    Effect.mapError(
      () =>
        new ModelVendorError({
          reason: "notSaved",
          detail: "Couldn't read this environment's settings.",
        }),
    ),
  );

  const savedInstance = Effect.fnUntraced(function* (
    settings: ServerSettings,
    { vendor, instanceId }: CheckModelVendorInput,
  ) {
    if (instanceId === undefined) return undefined;
    const instance = settings.providerInstances[instanceId];
    // A saved key goes only to the vendor it was saved for.
    if ((instance?.config as { vendor?: unknown } | undefined)?.vendor !== vendor) {
      return yield* new ModelVendorError({
        reason: "unknownInstance",
        detail: `That ${MODEL_VENDORS[vendor].label} provider no longer exists.`,
      });
    }
    return instance;
  });

  const resolveKey = Effect.fnUntraced(function* (
    input: CheckModelVendorInput,
    instance: ProviderInstanceConfig | undefined,
  ) {
    if (input.key !== undefined) return Redacted.make(input.key);
    if (input.signIn !== undefined && input.vendor === "openrouter") {
      const held = yield* signIns.providerKey(input.signIn);
      if (held !== undefined) return held;
      return yield* new ModelVendorError({
        reason: "noKey",
        detail: "That sign-in has expired. Sign in again.",
      });
    }
    const saved = instance?.environment?.find(({ name }) => name === KEY_VARIABLE)?.value;
    const key =
      saved === undefined
        ? ""
        : yield* requireSettingsSecret(secrets, saved).pipe(
            Effect.mapError(
              (cause) => new ModelVendorError({ reason: "noKey", detail: cause.message }),
            ),
          );
    if (key.trim() !== "") return Redacted.make(key);
    return yield* new ModelVendorError({
      reason: "noKey",
      detail: `Enter your ${MODEL_VENDORS[input.vendor].label} key.`,
    });
  });

  const check = Effect.fn("ModelVendors.check")(function* (input: CheckModelVendorInput) {
    const instance = yield* savedInstance(yield* readSettings, input);
    const key = yield* resolveKey(input, instance);
    return yield* checkKey(input.vendor, key, savedPlan(instance)).pipe(
      Effect.catchIf(
        (error) => error.reason === "unreachable",
        () => Effect.succeed({ status: "unreachable" as const, models: [] }),
      ),
    );
  });

  const newInstanceId = (settings: ServerSettings, vendor: ModelVendorId) => {
    const taken = (id: string) =>
      Object.hasOwn(settings.providerInstances, id) || Object.hasOwn(settings.textGenerators, id);
    const base = vendor === "opencode" ? "opencode-models" : vendor;
    let id: string = base;
    for (let suffix = 2; taken(id); suffix += 1) id = `${base}_${suffix}`;
    return ProviderInstanceId.make(id);
  };

  const save = Effect.fn("ModelVendors.save")(function* (input: SaveModelVendorInput) {
    const { vendor } = input;
    const { label } = MODEL_VENDORS[vendor];
    const settings = yield* readSettings;
    const existing = yield* savedInstance(settings, input);
    const key = yield* resolveKey(input, existing);
    const previousPlan = savedPlan(existing);
    const requestedPlan = input.plan ?? previousPlan;
    if (
      vendor === "opencode" &&
      previousPlan !== undefined &&
      requestedPlan !== previousPlan &&
      input.confirmPlanChange !== true
    ) {
      return yield* new ModelVendorError({
        reason: "notSaved",
        detail: "Confirm the OpenCode billing change before saving.",
      });
    }
    const listed = yield* checkKey(vendor, key, requestedPlan);
    if (vendor === "opencode" && listed.status !== "ok") {
      return yield* new ModelVendorError({
        reason: listed.status,
        detail: `OpenCode couldn't verify this key and plan (${listed.status}).`,
      });
    }
    const plan = listed.plan;
    const backgroundModel = plan === undefined ? undefined : cheapestOpenCodeModel(listed.models);
    const openCodeName = (plan: OpenCodePlan) =>
      `OpenCode models · ${plan === "go" ? "Go subscription" : "Pay as you go"}`;
    const existingName = existing?.displayName;
    if (vendor === "opencode" && requestedPlan !== undefined && requestedPlan !== plan) {
      return yield* new ModelVendorError({
        reason: "notSaved",
        detail: "This key no longer has access to the selected OpenCode plan.",
      });
    }
    if (
      plan === "go" &&
      input.models.some(
        (slug) =>
          (slug === OPENCODE_FLASH || slug === "deepseek-v4-pro") &&
          !listed.models.some((model) => model.slug === slug),
      )
    ) {
      return yield* new ModelVendorError({ reason: "region", detail: OPENCODE_REGION_HELP });
    }
    if (listed.status === "wrongKey") {
      return yield* new ModelVendorError({
        reason: "wrongKey",
        detail: `${label} didn't accept this key. Copy it again and paste the whole key.`,
      });
    }
    const vendorModels = input.models.flatMap(
      (slug) => listed.models.find((model) => model.slug === slug) ?? [],
    );
    if (vendorModels.length === 0) {
      return yield* new ModelVendorError({
        reason: "notSaved",
        detail: `${label} no longer offers those models. Pick another one.`,
      });
    }
    const notSaved = new ModelVendorError({
      reason: "notSaved",
      detail: `Couldn't save ${label}. Your organization may not allow it, or Fox can't write its settings.`,
    });
    const instanceId = input.instanceId ?? newInstanceId(settings, vendor);
    // Its own folder, so the person's Claude sign-in and settings are never read or changed.
    const homePath = path.join(stateDir, "model-vendors", instanceId);
    yield* fileSystem
      .makeDirectory(homePath, { recursive: true, mode: 0o700 })
      .pipe(Effect.mapError(() => notSaved));
    const replaceKey = input.key !== undefined || input.signIn !== undefined;
    const savedKey = existing?.environment?.find(({ name }) => name === KEY_VARIABLE);
    // The same Claude Code the person uses, when theirs isn't the one on PATH.
    const claude = settings.providerInstances[defaultInstanceIdForDriver(CLAUDE_DRIVER)];
    const binaryPath = (claude?.config as { readonly binaryPath?: unknown } | undefined)
      ?.binaryPath;
    const instance: ProviderInstanceConfig = {
      ...(existing ?? {
        driver: CLAUDE_DRIVER,
        displayName: label,
        enabled: true,
        // Usage reads Claude plans, which a vendor's key has none of.
        usageAccess: "denied",
      }),
      ...(plan !== undefined &&
      (!existingName || (previousPlan !== undefined && existingName === openCodeName(previousPlan)))
        ? { displayName: openCodeName(plan) }
        : {}),
      // The driver sets these again as it starts Claude Code. Saved too, so a terminal, or an
      // older version that doesn't know vendors, sends the key to the same host.
      environment: [
        replaceKey || savedKey === undefined
          ? { name: KEY_VARIABLE, value: Redacted.value(key), sensitive: true }
          : savedKey,
        { name: "ANTHROPIC_BASE_URL", value: modelVendorBaseUrl(vendor, plan), sensitive: false },
        { name: "ANTHROPIC_API_KEY", value: "", sensitive: false },
        { name: "CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST", value: "1", sensitive: false },
        { name: "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", value: "1", sensitive: false },
      ],
      config: {
        ...(existing?.config as object | undefined),
        ...(typeof binaryPath === "string" ? { binaryPath } : {}),
        homePath,
        vendor,
        vendorModels,
        ...(plan === undefined ? {} : { vendorPlan: plan }),
        ...(backgroundModel === undefined ? {} : { vendorBackgroundModel: backgroundModel }),
      },
    };
    yield* saving.withPermits(1)(
      Effect.gen(function* () {
        if (vendor === "opencode" && existing !== undefined) {
          const current = yield* savedInstance(yield* readSettings, input);
          if (savedPlan(current) !== previousPlan) {
            return yield* new ModelVendorError({
              reason: "notSaved",
              detail: "The OpenCode billing plan changed. Check this key again.",
            });
          }
        }
        yield* settingsService
          .updateProviderInstance({
            operation: existing === undefined ? "create" : "upsert",
            instanceId,
            instance,
          })
          .pipe(Effect.mapError(() => notSaved));
      }),
    );
    if (input.signIn !== undefined) yield* signIns.forgetProviderKey(input.signIn);
    return { instanceId };
  });

  return ModelVendors.of({ check, save });
});

export const layer = Layer.effect(ModelVendors, make).pipe(
  Layer.provide(SecretResolverLayer.layer),
);
