import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import { getProviderSummary } from "./providerStatus.ts";

const provider: ServerProvider = {
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated", label: "ChatGPT" },
  checkedAt: "2026-08-23T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
};

describe("getProviderSummary", () => {
  it("does not hide a provider error behind a previous authenticated state", () => {
    expect(
      getProviderSummary({
        ...provider,
        status: "error",
        message: "The provider process failed to start.",
      }),
    ).toEqual({
      headline: "Unavailable",
      detail: "The provider process failed to start.",
    });
  });

  it("calls OpenCode ready, since it has no account to be signed in to", () => {
    const summary = getProviderSummary({
      ...provider,
      driver: ProviderDriverKind.make("opencode"),
      auth: { status: "authenticated", type: "opencode" },
    });
    expect(summary.headline).toBe("Ready");
  });

  it("says that OpenCode without an account has free models", () => {
    const model = (slug: string, name: string) => ({
      slug,
      name,
      isCustom: false,
      capabilities: null,
    });
    const openCode = {
      ...provider,
      driver: ProviderDriverKind.make("opencode"),
      models: [
        model("opencode/flash-free", "Flash Free"),
        { ...model("opencode/big-pickle", "Big Pickle"), inputPrice: 0, outputPrice: 0 },
      ],
    };
    expect(getProviderSummary(openCode).headline).toBe("Ready, free models");
    const withAccount = {
      ...openCode,
      models: [...openCode.models, model("openai/gpt-5.4", "GPT-5.4")],
    };
    expect(getProviderSummary(withAccount).headline).toBe("Ready");
  });

  it("keeps authentication failures actionable when their provider status is error", () => {
    expect(
      getProviderSummary({
        ...provider,
        status: "error",
        auth: { status: "unauthenticated" },
        message: "Run codex login.",
      }),
    ).toEqual({
      headline: "Not signed in",
      detail: "Run codex login.",
    });
  });
});
