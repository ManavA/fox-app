import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import type { ModelVendorModel } from "@t3tools/contracts/modelVendor";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";

import { compileClaudeModelSelection } from "../claudeModelOptions.ts";
import {
  vendorClaudeEnvironment,
  vendorFailureMessage,
  vendorModelCatalog,
} from "./claudeVendor.ts";
import { mergeClaudeProcessEnvironment } from "./Drivers/ClaudeHome.ts";

const coder: ModelVendorModel = {
  slug: "maker/coder",
  name: "Coder",
  contextWindowTokens: 131_072,
  inputPrice: 0.3,
  outputPrice: 1.2,
  efforts: ["high", "low"],
};
const large: ModelVendorModel = {
  slug: "maker/large",
  name: "Large",
  contextWindowTokens: 1_048_576,
  inputPrice: 0.1,
  outputPrice: 0.4,
};

const HOST = {
  PATH: "/usr/bin",
  ANTHROPIC_API_KEY: "person-key",
  ANTHROPIC_AUTH_TOKEN: "person-token",
  ANTHROPIC_BASE_URL: "https://person.example",
  ANTHROPIC_CUSTOM_HEADERS: "x-person: 1",
  ANTHROPIC_MODEL: "person-model",
  CLAUDE_CODE_OAUTH_TOKEN: "person-oauth",
  CLAUDE_CODE_USE_BEDROCK: "1",
  CLAUDE_CODE_SKIP_BEDROCK_AUTH: "1",
  CLAUDE_CODE_SUBAGENT_MODEL: "person-subagent",
};

it.layer(NodeServices.layer)("vendor environment", (it) => {
  const merge = (
    environment: ReadonlyArray<{ name: string; value: string; sensitive: boolean }>,
    host: NodeJS.ProcessEnv = HOST,
  ) =>
    mergeClaudeProcessEnvironment(
      {
        homePath: "/fox/model-vendors/openrouter",
        enabled: true,
        vendor: "openrouter",
        vendorModels: [coder, large],
      },
      environment,
      host,
    );

  it.effect("sends only the vendor's key, and only to the vendor", () =>
    Effect.gen(function* () {
      const environment = yield* merge([
        { name: "ANTHROPIC_AUTH_TOKEN", value: "vendor-key", sensitive: true },
        { name: "ANTHROPIC_BASE_URL", value: "https://elsewhere.example", sensitive: false },
        { name: "ANTHROPIC_CUSTOM_HEADERS", value: "x-saved: 1", sensitive: false },
      ]);
      expect(environment).toMatchObject({
        ANTHROPIC_AUTH_TOKEN: "vendor-key",
        ANTHROPIC_BASE_URL: "https://openrouter.ai/api",
        ANTHROPIC_API_KEY: "",
        CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: "1",
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        ANTHROPIC_DEFAULT_OPUS_MODEL: "maker/coder",
        ANTHROPIC_DEFAULT_HAIKU_MODEL: "maker/large[1m]",
      });
      expect(JSON.stringify(environment)).not.toMatch(/person|elsewhere|x-saved/u);
      expect(environment.CLAUDE_CODE_USE_BEDROCK).toBeUndefined();
      expect(environment.CLAUDE_CODE_SKIP_BEDROCK_AUTH).toBeUndefined();
    }),
  );

  it.effect("never stands the person's own token in for a missing key", () =>
    Effect.gen(function* () {
      expect((yield* merge([])).ANTHROPIC_AUTH_TOKEN).toBe("");
    }),
  );

  it.effect("drops the person's variables in any spelling, as Windows reads them", () =>
    Effect.gen(function* () {
      const environment = yield* merge([], { anthropic_api_key: "person-key" });
      expect(JSON.stringify(environment)).not.toContain("person-key");
    }),
  );

  it.effect("leaves the person's own Claude provider as it was", () =>
    Effect.gen(function* () {
      const environment = yield* mergeClaudeProcessEnvironment(
        { homePath: "", enabled: true },
        [],
        HOST,
      );
      const { PATH: _, ...own } = HOST;
      expect(environment).toMatchObject(own);
      expect(environment.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST).toBeUndefined();
    }),
  );
});

describe("vendor models", () => {
  const catalog = vendorModelCatalog("openrouter", [coder, large]);
  const compile = (model: string, effort?: string) =>
    compileClaudeModelSelection(
      {
        instanceId: ProviderInstanceId.make("openrouter"),
        model,
        ...(effort === undefined ? {} : { options: [{ id: "effort", value: effort }] }),
      },
      catalog,
    );

  it("offers only the picked models and starts on the first", () => {
    expect(catalog.models.map(({ model }) => [model.slug, model.isDefault ?? false])).toEqual([
      ["maker/coder", true],
      ["maker/large", false],
    ]);
  });

  it("tells Claude Code each model's real window", () => {
    expect(compile("maker/coder")).toMatchObject({
      apiModelId: "maker/coder",
      maxContextTokens: 131_072,
    });
    expect(compile("maker/large")).toMatchObject({
      apiModelId: "maker/large[1m]",
      maxContextTokens: undefined,
    });
  });

  it("starts on the vendor's own effort, else on Claude Code's", () => {
    expect(compile("maker/coder").effort).toBe("high");
    expect(compile("maker/coder", "low").effort).toBe("low");
    expect(compile("maker/large").effort).toBeUndefined();
    const lowByDefault = vendorModelCatalog("openrouter", [{ ...coder, defaultEffort: "low" }]);
    expect(
      compileClaudeModelSelection(
        { instanceId: ProviderInstanceId.make("openrouter"), model: "maker/coder" },
        lowByDefault,
      ).effort,
    ).toBe("low");
  });

  it("writes titles only with the cheapest picked model", () => {
    const writers = (vendor: "openrouter" | "deepseek", models: ReadonlyArray<ModelVendorModel>) =>
      vendorModelCatalog(vendor, models)
        .models.filter(({ model }) => model.supportsTextGeneration !== false)
        .map(({ model }) => model.slug);
    expect(writers("openrouter", [coder, large])).toEqual(["maker/large"]);
    // DeepSeek's list has no prices.
    const pro = { slug: "deepseek-pro", name: "Pro" };
    const flash = { slug: "deepseek-flash", name: "Flash" };
    expect(writers("deepseek", [pro, flash])).toEqual(["deepseek-flash"]);
    expect(writers("deepseek", [pro])).toEqual(["deepseek-pro"]);
  });

  it("passes on each model's size and price for clients to show", () => {
    expect(catalog.models[0]?.model).toMatchObject({
      contextWindowTokens: 131_072,
      inputPrice: 0.3,
      outputPrice: 1.2,
    });
  });

  it("explains a refused key and an empty account in plain words", () => {
    expect(vendorFailureMessage("deepseek", 401)).toContain("didn't accept the key");
    expect(vendorFailureMessage("openrouter", 402)).toContain("no credit left");
    expect(vendorFailureMessage("openrouter", 500)).toBeUndefined();
  });
});

it("keeps OpenCode background roles on a cheap model from the selected plan", () => {
  const flash = {
    slug: "deepseek-v4.1-flash",
    name: "DeepSeek V4.1 Flash",
    inputPrice: 0.15,
  };
  const pro = { slug: "deepseek-v4-pro", name: "DeepSeek V4 Pro", inputPrice: 0.66 };
  expect(
    vendorClaudeEnvironment(
      {
        vendor: "opencode",
        vendorPlan: "go",
        vendorModels: [pro, flash],
      },
      { ANTHROPIC_AUTH_TOKEN: "test-key", ANTHROPIC_BASE_URL: "https://example.com" },
    ),
  ).toMatchObject({
    ANTHROPIC_BASE_URL: "https://opencode.ai/inference/go/anthropic",
    ANTHROPIC_DEFAULT_HAIKU_MODEL: flash.slug,
    CLAUDE_CODE_SUBAGENT_MODEL: flash.slug,
  });
  expect(vendorModelCatalog("opencode", [pro, flash], "go").models[0]?.model).not.toHaveProperty(
    "inputPrice",
  );
  expect(vendorFailureMessage("opencode", undefined, "go", "API Error: 429 rate limit")).toContain(
    "Go limit",
  );
  expect(vendorFailureMessage("opencode", 429, "go")).toContain("Go limit");
  expect(vendorFailureMessage("opencode", 403, "go", "No upstream allowed in region")).toContain(
    "Settings, Privacy, Regions",
  );
});
