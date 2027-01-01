import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { providerClients } from "@t3tools/client-runtime/provider-clients";
import { describe, expect, it } from "vite-plus/test";

import {
  draftRuntimeModeLimitsInstance,
  draftSupportedRuntimeModes,
  resolveCompatibleRuntimeMode,
  resolveRuntimeModeOptions,
} from "./runtimeModeConfig";

describe("draftSupportedRuntimeModes", () => {
  const supervisedOnly = {
    instanceId: "fx",
    supportedRuntimeModes: ["approval-required"],
  } as const;
  const noAuto = {
    instanceId: "muse",
    supportedRuntimeModes: ["approval-required", "full-access"],
  } as const;
  const everyMode = { instanceId: "codex" };
  const providers = [supervisedOnly, noAuto, everyMode];

  it("offers only modes every selected agent can use", () => {
    const modes = draftSupportedRuntimeModes(
      undefined,
      [supervisedOnly, noAuto, everyMode],
      providers,
    );
    expect(modes).toEqual(["approval-required"]);
  });

  it("does not offer a mode when selected agents share none", () => {
    const fullAccessOnly = {
      instanceId: "cursor",
      supportedRuntimeModes: ["full-access"],
    } as const;
    const modes = draftSupportedRuntimeModes(
      undefined,
      [supervisedOnly, fullAccessOnly],
      [...providers, fullAccessOnly],
    );
    expect(resolveCompatibleRuntimeMode("approval-required", modes).modes).toEqual([]);
  });
});

describe("draftRuntimeModeLimitsInstance", () => {
  const claude = { instanceId: "claude" };
  const codex = { instanceId: "codex" };

  it.each([
    { label: "no multi-model selection", selections: null, expected: "active" },
    { label: "models that share one provider", selections: [claude, claude], expected: "claude" },
    { label: "models on different providers", selections: [claude, codex], expected: undefined },
  ])("checks the limits of the provider every thread uses: $label", ({ selections, expected }) => {
    expect(draftRuntimeModeLimitsInstance("active", selections)).toBe(expected);
  });
});

describe("permission choices", () => {
  it("explains why Supervised is unavailable without changing a saved Supervised choice", () => {
    const { modes, mode } = resolveCompatibleRuntimeMode("approval-required", ["full-access"]);
    expect(mode).toBe("approval-required");
    const options = resolveRuntimeModeOptions(modes, undefined);
    expect(options.find((option) => option.mode === "approval-required")?.disabledReason).toBe(
      "This agent cannot ask for approval. Choose another agent to use Supervised.",
    );
    expect(options.find((option) => option.mode === "full-access")?.disabledReason).toBeUndefined();
  });
});

describe("permission picker for registered agents", () => {
  const modesByDriver: Record<string, ReadonlyArray<RuntimeMode> | null> = {
    codex: null,
    claudeAgent: null,
    cursor: ["auto", "full-access"],
    fx: ["approval-required", "auto", "full-access"],
    opencode: null,
    githubCopilot: null,
    antigravity: ["approval-required", "auto-accept-edits", "full-access"],
    kiro: ["approval-required", "full-access"],
    pi: ["approval-required", "auto-accept-edits", "full-access"],
    muse: ["approval-required", "auto", "full-access"],
    acpRegistry: ["full-access"],
  };

  it.each(providerClients.definitions)(
    "$driverKind explains missing permission choices",
    ({ driverKind }) => {
      const advertised = modesByDriver[driverKind];
      expect(advertised).toBeDefined();
      const { modes } = resolveCompatibleRuntimeMode("full-access", advertised ?? undefined);
      const options = resolveRuntimeModeOptions(modes, undefined);
      expect(options).toHaveLength(4);
      expect(
        options
          .filter((option) => option.disabledReason === undefined)
          .map((option) => option.mode),
      ).toEqual(advertised ?? ["approval-required", "auto-accept-edits", "auto", "full-access"]);
    },
  );
});
