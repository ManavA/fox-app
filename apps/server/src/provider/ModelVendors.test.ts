import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import { expect } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as SecretResolverLayer from "../secrets/SecretResolver.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CloudSpeech from "../speech/CloudSpeech.ts";
import * as OpenRouterSignIn from "../speech/OpenRouterSignIn.ts";
import * as ModelVendors from "./ModelVendors.ts";

const KEY = "made-up-key";

const listed = (id: string, extra: object = {}) => ({
  id,
  name: `Maker: ${id}`,
  context_length: 262_144,
  pricing: { prompt: "0.0000003", completion: "0.0000012" },
  supported_parameters: ["tools"],
  endpoints: ["/api/v1/messages"],
  architecture: { output_modalities: ["text"] },
  ...extra,
});

const OPENROUTER: Record<string, () => Response> = {
  "/api/v1/key": () => Response.json({ data: { limit_remaining: null } }),
  "/api/v1/credits": () => Response.json({ data: { total_credits: 10, total_usage: 4 } }),
  "/api/v1/models": () =>
    Response.json({
      data: [
        listed("maker/coder", {
          top_provider: { context_length: 131_072 },
          reasoning: { supported_efforts: ["high", "low"], default_effort: "high" },
        }),
        listed("maker/varies", { pricing: { prompt: "-1", completion: "-1" } }),
        listed("maker/no-tools", { supported_parameters: ["temperature"] }),
        listed("maker/batch", { endpoints: ["/api/v1/batches"] }),
        listed("maker/painter", { architecture: { output_modalities: ["image"] } }),
        listed("maker/retired", { expiration_date: "1969-01-01" }),
      ],
    }),
  "/api/v1/auth/keys": () => Response.json({ key: "signed-in-key" }),
};

const DEEPSEEK: Record<string, () => Response> = {
  "/user/balance": () => Response.json({ is_available: true }),
  "/models": () =>
    Response.json({
      data: [
        {
          id: "deepseek-flash",
          name: "DeepSeek Flash",
          context_window: 1_048_576,
          effort: { supported_levels: ["low", "high", "max"], default_level: "high" },
        },
      ],
    }),
};

const setup = (routes: Record<string, () => Response>) => {
  const requests: Array<{ url: URL; authorization: string | undefined }> = [];
  const httpLayer = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.sync(() => {
        const url = new URL(request.url);
        requests.push({ url, authorization: request.headers.authorization });
        return HttpClientResponse.fromWeb(
          request,
          routes[url.pathname]?.() ?? new Response(null, { status: 404 }),
        );
      }),
    ),
  );
  const layer = ModelVendors.layer.pipe(
    Layer.provideMerge(
      OpenRouterSignIn.layer.pipe(
        Layer.provideMerge(CloudSpeech.layer.pipe(Layer.provide(SecretResolverLayer.layer))),
      ),
    ),
    Layer.provide(httpLayer),
    Layer.provideMerge(ServerSettings.ServerSettingsService.layerTest()),
    Layer.provideMerge(
      ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-model-vendors-" }),
    ),
    Layer.provideMerge(NodeCrypto.layer),
    Layer.provideMerge(NodeServices.layer),
  );
  return { requests, layer };
};

it.effect("lists only OpenRouter models a chat can use, with their size and price", () => {
  const fake = setup(OPENROUTER);
  return Effect.gen(function* () {
    const vendors = yield* ModelVendors.ModelVendors;
    expect(yield* vendors.check({ vendor: "openrouter", key: KEY })).toEqual({
      status: "ok",
      models: [
        {
          slug: "maker/coder",
          name: "Maker: maker/coder",
          contextWindowTokens: 131_072,
          inputPrice: 0.3,
          outputPrice: 1.2,
          efforts: ["high", "low"],
          defaultEffort: "high",
        },
        { slug: "maker/varies", name: "Maker: maker/varies", contextWindowTokens: 262_144 },
      ],
    });
    expect(new Set(fake.requests.map(({ url }) => url.origin))).toEqual(
      new Set(["https://openrouter.ai"]),
    );
    expect(
      fake.requests.find(({ url }) => url.pathname.endsWith("/models"))?.authorization,
    ).toBeUndefined();
  }).pipe(Effect.provide(fake.layer));
});

const status = (
  vendor: "openrouter" | "deepseek",
  routes: Record<string, () => Response>,
  expected: string,
) => {
  const fake = setup(routes);
  return Effect.gen(function* () {
    const vendors = yield* ModelVendors.ModelVendors;
    expect((yield* vendors.check({ vendor, key: KEY })).status).toBe(expected);
  }).pipe(Effect.provide(fake.layer));
};
const refuse = (code: number) => () => Response.json({ error: {} }, { status: code });

it.effect("says when OpenRouter refuses the key", () =>
  status("openrouter", { ...OPENROUTER, "/api/v1/key": refuse(401) }, "wrongKey"),
);
it.effect("says when OpenRouter credit is used up", () =>
  status(
    "openrouter",
    {
      ...OPENROUTER,
      "/api/v1/credits": () => Response.json({ data: { total_credits: 5, total_usage: 5 } }),
    },
    "noCredit",
  ),
);
it.effect("says when the OpenRouter key's own limit is used up", () =>
  status(
    "openrouter",
    { ...OPENROUTER, "/api/v1/key": () => Response.json({ data: { limit_remaining: 0 } }) },
    "noCredit",
  ),
);
it.effect("accepts an OpenRouter key that may not read its credit", () =>
  status("openrouter", { ...OPENROUTER, "/api/v1/credits": refuse(403) }, "ok"),
);
it.effect("says when DeepSeek refuses the key", () =>
  status("deepseek", { ...DEEPSEEK, "/user/balance": refuse(401) }, "wrongKey"),
);
it.effect("says when a DeepSeek account has no credit", () =>
  status(
    "deepseek",
    { ...DEEPSEEK, "/user/balance": () => Response.json({ is_available: false }) },
    "noCredit",
  ),
);
it.effect("tells a vendor that is down from a wrong key", () =>
  status("deepseek", { ...DEEPSEEK, "/user/balance": refuse(503) }, "unreachable"),
);

it.effect("saves DeepSeek as its own provider with its own folder and a sensitive key", () => {
  const fake = setup(DEEPSEEK);
  return Effect.gen(function* () {
    const vendors = yield* ModelVendors.ModelVendors;
    const settings = yield* ServerSettings.ServerSettingsService;
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const { instanceId } = yield* vendors.save({
      vendor: "deepseek",
      key: KEY,
      models: ["deepseek-flash"],
    });
    expect(instanceId).toBe("deepseek");
    const saved = (yield* settings.getSettings).providerInstances[instanceId];
    expect(saved).toMatchObject({ driver: "claudeAgent", displayName: "DeepSeek", enabled: true });
    expect(saved?.environment).toContainEqual({
      name: "ANTHROPIC_AUTH_TOKEN",
      value: KEY,
      sensitive: true,
    });
    const config = saved?.config as { homePath: string; vendor: string; vendorModels: unknown[] };
    expect(config.homePath.startsWith(stateDir)).toBe(true);
    expect(config.vendor).toBe("deepseek");
    expect(config.vendorModels).toHaveLength(1);

    const second = yield* vendors.save({
      vendor: "deepseek",
      key: "another-key",
      models: ["deepseek-flash"],
    });
    expect(second.instanceId).toBe("deepseek_2");
  }).pipe(Effect.provide(fake.layer));
});

it.effect("changes models with the saved key, which never goes to another vendor", () => {
  const fake = setup({ ...OPENROUTER, ...DEEPSEEK });
  return Effect.gen(function* () {
    const vendors = yield* ModelVendors.ModelVendors;
    const settings = yield* ServerSettings.ServerSettingsService;
    const { instanceId } = yield* vendors.save({
      vendor: "openrouter",
      key: KEY,
      models: ["maker/coder"],
    });
    yield* vendors.save({
      vendor: "openrouter",
      instanceId,
      models: ["maker/varies", "maker/coder"],
    });
    const saved = (yield* settings.getSettings).providerInstances[instanceId];
    expect(saved?.environment?.find(({ name }) => name === "ANTHROPIC_AUTH_TOKEN")?.value).toBe(
      KEY,
    );
    expect(
      (saved!.config as { vendorModels: Array<{ slug: string }> }).vendorModels.map(
        ({ slug }) => slug,
      ),
    ).toEqual(["maker/varies", "maker/coder"]);

    const sent = fake.requests.length;
    const error = yield* vendors.check({ vendor: "deepseek", instanceId }).pipe(Effect.flip);
    expect(error.reason).toBe("unknownInstance");
    const missing = yield* vendors
      .check({ vendor: "deepseek", instanceId: ProviderInstanceId.make("gone") })
      .pipe(Effect.flip);
    expect(missing.reason).toBe("unknownInstance");
    expect(fake.requests).toHaveLength(sent);
  }).pipe(Effect.provide(fake.layer));
});

it.effect("saves nothing when the key is wrong", () => {
  const fake = setup({ ...DEEPSEEK, "/user/balance": refuse(401) });
  return Effect.gen(function* () {
    const vendors = yield* ModelVendors.ModelVendors;
    const settings = yield* ServerSettings.ServerSettingsService;
    const error = yield* vendors
      .save({ vendor: "deepseek", key: KEY, models: ["deepseek-flash"] })
      .pipe(Effect.flip);
    expect(error.reason).toBe("wrongKey");
    expect(error.message).not.toContain(KEY);
    expect((yield* settings.getSettings).providerInstances).toEqual({});
  }).pipe(Effect.provide(fake.layer));
});

it.effect("adds OpenRouter from a sign-in without touching the voice key", () => {
  const fake = setup(OPENROUTER);
  return Effect.gen(function* () {
    const vendors = yield* ModelVendors.ModelVendors;
    const signIn = yield* OpenRouterSignIn.OpenRouterSignIn;
    const settings = yield* ServerSettings.ServerSettingsService;
    const { state } = yield* signIn.start({ callbackUrl: null, label: "Fox", purpose: "provider" });
    yield* signIn.finish(state, "code");
    const { instanceId } = yield* vendors.save({
      vendor: "openrouter",
      signIn: state,
      models: ["maker/coder"],
    });
    const current = yield* settings.getSettings;
    expect(current.providerInstances[instanceId]?.environment).toContainEqual({
      name: "ANTHROPIC_AUTH_TOKEN",
      value: "signed-in-key",
      sensitive: true,
    });
    expect(current.cloudSpeechCredentials.openrouter).toBeFalsy();
    const reused = yield* vendors.check({ vendor: "openrouter", signIn: state }).pipe(Effect.flip);
    expect(reused.reason).toBe("noKey");
  }).pipe(Effect.provide(fake.layer));
});
