import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- The redirect test uses an isolated HTTP server.
import * as NodeHttp from "node:http";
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

const setup = (
  routes: Record<string, (authorization?: string) => Response>,
  transport?: Layer.Layer<HttpClient.HttpClient>,
) => {
  const requests: Array<{ url: URL; authorization: string | undefined }> = [];
  const httpLayer = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.sync(() => {
        const url = new URL(request.url);
        requests.push({ url, authorization: request.headers.authorization });
        return HttpClientResponse.fromWeb(
          request,
          routes[url.pathname]?.(request.headers.authorization) ??
            new Response(null, { status: 404 }),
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
    Layer.provide(transport ?? httpLayer),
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

const openCodeModel = (id: string, price = 0.3) => ({
  id,
  name: id,
  type: "chat",
  limit: { context: 1_048_576 },
  cost: { text: { input: { price }, output: { price } } },
  capabilities: { tools: { supported: true }, reasoning: { effort: ["low", "high"] } },
});
const flash = "deepseek-v4.1-flash";
const consoleModels = "/console/api/v1/models";
const creditsModels = [
  openCodeModel("credits-model", 0.1),
  openCodeModel(flash),
  openCodeModel("trial", 0),
];
const goModels = [openCodeModel("go-model")];
const byId = (models: ReadonlyArray<ReturnType<typeof openCodeModel>>) =>
  Object.fromEntries(models.map((model) => [model.id, model]));
const openCodeRoutes = (credits: boolean, go: boolean) => ({
  [consoleModels]: () =>
    Response.json({
      ...(credits ? { opencode: { models: byId(creditsModels) } } : {}),
      ...(go ? { "opencode-go": { models: byId(goModels) } } : {}),
      "console-custom": { models: byId([openCodeModel("private-model")]) },
    }),
});

it.effect.each([
  { credits: true, go: false },
  { credits: false, go: true },
  { credits: true, go: true },
] as const)(
  "discovers OpenCode plans from one request (credits: $credits, Go: $go)",
  ({ credits, go }) => {
    const fake = setup(openCodeRoutes(credits, go));
    return Effect.gen(function* () {
      const vendors = yield* ModelVendors.ModelVendors;
      const result = yield* vendors.check({ vendor: "opencode", key: KEY });
      expect(result.status).toBe("ok");
      expect(
        result.plans?.map(({ plan, models }) => [plan, models.map(({ slug }) => slug)]),
      ).toEqual([
        ...(go ? [["go", ["go-model"]]] : []),
        ...(credits ? [["credits", [flash, "credits-model"]]] : []),
      ]);
      if (credits) {
        expect(result.plans?.find(({ plan }) => plan === "credits")?.models[0]).toMatchObject({
          contextWindowTokens: 1_048_576,
          inputPrice: 0.3,
          efforts: ["low", "high"],
          defaultEffort: "high",
        });
      }
      expect(fake.requests.map(({ url, authorization }) => [url.href, authorization])).toEqual([
        [`https://opencode.ai${consoleModels}`, `Bearer ${KEY}`],
      ]);
    }).pipe(Effect.provide(fake.layer));
  },
);

it.effect("defaults to the OpenCode plan with usable models when Go has none", () => {
  const fake = setup({
    [consoleModels]: () =>
      Response.json({
        opencode: { models: byId(creditsModels) },
        "opencode-go": { models: byId([openCodeModel("trial", 0)]) },
      }),
  });
  return Effect.gen(function* () {
    const vendors = yield* ModelVendors.ModelVendors;
    const result = yield* vendors.check({ vendor: "opencode", key: KEY });
    expect(result.plan).toBe("credits");
  }).pipe(Effect.provide(fake.layer));
});

it.effect("keeps the OpenCode plan on edit and rejects models from the other plan", () => {
  const fake = setup(openCodeRoutes(true, true));
  return Effect.gen(function* () {
    const vendors = yield* ModelVendors.ModelVendors;
    const settings = yield* ServerSettings.ServerSettingsService;
    const { instanceId } = yield* vendors.save({
      vendor: "opencode",
      key: KEY,
      plan: "credits",
      models: [flash],
    });
    expect(instanceId).not.toBe("opencode");
    yield* vendors.save({ vendor: "opencode", instanceId, models: ["credits-model"] });
    const afterEdit = yield* vendors.check({ vendor: "opencode", instanceId });
    expect(afterEdit.plan).toBe("credits");
    const bad = yield* vendors
      .save({
        vendor: "opencode",
        instanceId,
        plan: "go",
        confirmPlanChange: true,
        models: [flash],
      })
      .pipe(Effect.flip);
    expect(bad.reason).toBe("region");
    for (const [plan, slug, url] of [
      ["credits", flash, "https://opencode.ai/inference/anthropic"],
      ["go", "go-model", "https://opencode.ai/inference/go/anthropic"],
    ] as const) {
      yield* vendors.save({
        vendor: "opencode",
        instanceId,
        plan,
        confirmPlanChange: true,
        models: [slug],
      });
      const saved = (yield* settings.getSettings).providerInstances[instanceId];
      expect(saved?.config).toMatchObject({
        vendorPlan: plan,
        vendorBackgroundModel: { slug: plan === "credits" ? "credits-model" : "go-model" },
      });
      expect(saved?.environment).toContainEqual({
        name: "ANTHROPIC_BASE_URL",
        value: url,
        sensitive: false,
      });
    }
  }).pipe(Effect.provide(fake.layer));
});

it.effect("preserves the saved Go key until a billing change is confirmed", () => {
  const replacement = "replacement-key";
  const go = openCodeRoutes(false, true)[consoleModels];
  const credits = openCodeRoutes(true, false)[consoleModels];
  const fake = setup({
    [consoleModels]: (authorization) =>
      authorization === `Bearer ${replacement}` ? credits() : go(),
  });
  return Effect.gen(function* () {
    const vendors = yield* ModelVendors.ModelVendors;
    const { instanceId } = yield* vendors.save({
      vendor: "opencode",
      key: KEY,
      plan: "go",
      models: ["go-model"],
    });
    const change = {
      vendor: "opencode",
      instanceId,
      key: replacement,
      plan: "credits",
      models: [flash],
    } as const;
    const refusal = yield* vendors.save(change).pipe(Effect.result);
    expect(refusal._tag).toBe("Failure");
    const current = yield* vendors.check({ vendor: "opencode", instanceId });
    expect(current.plan).toBe("go");
    expect(fake.requests.at(-1)?.authorization).toBe(`Bearer ${KEY}`);
    yield* vendors.save({ ...change, confirmPlanChange: true });
    expect((yield* vendors.check({ vendor: "opencode", instanceId })).plan).toBe("credits");
    expect(fake.requests.at(-1)?.authorization).toBe(`Bearer ${replacement}`);
  }).pipe(Effect.provide(fake.layer));
});

it.effect("refuses a Go edit when another save changes the billing plan during verification", () =>
  Effect.gen(function* () {
    const verifying = yield* Deferred.make<void>();
    const resume = yield* Deferred.make<void>();
    const catalog = openCodeRoutes(true, true)[consoleModels];
    let pause = false;
    const transport = Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.gen(function* () {
          if (pause && request.headers.authorization === `Bearer ${KEY}`) {
            yield* Deferred.succeed(verifying, undefined);
            yield* Deferred.await(resume);
          }
          return HttpClientResponse.fromWeb(request, catalog());
        }),
      ),
    );
    yield* Effect.gen(function* () {
      const vendors = yield* ModelVendors.ModelVendors;
      const { instanceId } = yield* vendors.save({
        vendor: "opencode",
        key: KEY,
        plan: "go",
        models: ["go-model"],
      });
      pause = true;
      const edit = yield* vendors
        .save({ vendor: "opencode", instanceId, plan: "go", models: ["go-model"] })
        .pipe(Effect.result, Effect.forkChild);
      yield* Deferred.await(verifying);
      yield* vendors.save({
        vendor: "opencode",
        instanceId,
        key: "another-key",
        plan: "credits",
        confirmPlanChange: true,
        models: [flash],
      });
      yield* Deferred.succeed(resume, undefined);
      expect((yield* Fiber.join(edit))._tag).toBe("Failure");
      expect((yield* vendors.check({ vendor: "opencode", instanceId })).plan).toBe("credits");
    }).pipe(Effect.provide(setup({}, transport).layer));
  }),
);

it.effect.each([
  { code: 401, expected: "wrongKey" },
  { code: 402, expected: "noCredit" },
  { code: 403, expected: "region" },
  { code: 429, expected: "goLimit" },
  { code: 503, expected: "unreachable" },
  { code: 302, expected: "unreachable" },
] as const)("reports OpenCode HTTP $code and saves nothing", ({ code, expected }) => {
  const fake = setup({
    [consoleModels]: () =>
      new Response(code === 403 ? "This region is disabled by workspace privacy settings" : null, {
        status: code,
        headers: { location: "https://other.example/" },
      }),
  });
  return Effect.gen(function* () {
    const vendors = yield* ModelVendors.ModelVendors;
    const settings = yield* ServerSettings.ServerSettingsService;
    expect((yield* vendors.check({ vendor: "opencode", key: KEY })).status).toBe(expected);
    expect(
      (yield* vendors.save({ vendor: "opencode", key: KEY, models: [flash] }).pipe(Effect.flip))
        .reason,
    ).toBe(expected);
    expect((yield* settings.getSettings).providerInstances).toEqual({});
    expect(fake.requests.map(({ url }) => url.host)).toEqual(["opencode.ai", "opencode.ai"]);
  }).pipe(Effect.provide(fake.layer));
});

it.effect("does not follow an OpenCode redirect, even on the same origin", () =>
  Effect.gen(function* () {
    const received: Array<[string | undefined, string | undefined]> = [];
    const server = yield* Effect.acquireRelease(
      Effect.promise(
        () =>
          new Promise<NodeHttp.Server>((resolve, reject) => {
            const server = NodeHttp.createServer((request, response) => {
              received.push([request.url, request.headers.authorization]);
              if (request.url === consoleModels)
                response.writeHead(302, { location: "/elsewhere" });
              response.end();
            });
            server.once("error", reject);
            server.listen(0, "127.0.0.1", () => resolve(server));
          }),
      ),
      (server) =>
        Effect.callback<void>((resume) => {
          server.close(() => resume(Effect.void));
        }),
    );
    const address = server.address();
    if (address === null || typeof address === "string")
      throw new Error("Missing test server port");
    const fake = setup({}, FetchHttpClient.layer);
    const result = yield* Effect.gen(function* () {
      const vendors = yield* ModelVendors.ModelVendors;
      return yield* vendors.check({ vendor: "opencode", key: KEY });
    }).pipe(
      Effect.provide(fake.layer),
      Effect.provideService(FetchHttpClient.Fetch, (input, init) => {
        const url = new URL(String(input));
        expect(url.origin).toBe("https://opencode.ai");
        // oxlint-disable-next-line effecttsgo/global-fetch -- Use native redirect handling against the test server.
        return fetch(`http://127.0.0.1:${address.port}${url.pathname}`, init);
      }),
    );
    expect(result.status).toBe("unreachable");
    expect(received).toEqual([[consoleModels, `Bearer ${KEY}`]]);
  }).pipe(Effect.scoped),
);
