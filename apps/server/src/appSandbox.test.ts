import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { inAppSandbox, NO_TERMINAL_DETAIL } from "./appSandbox.ts";
import { codexRuntimeModeTurnDefaults } from "./orchestration-v2/Adapters/CodexAdapter.ts";
import { unmanagedSettings } from "./policy/managedSettings.ts";
import { codexAppServerArgs } from "./provider/codexLaunchArgs.ts";
import { make } from "./terminal/NoPtyAdapter.ts";

it("is on only where the app says so", () => {
  expect(inAppSandbox({ FOX_APP_SANDBOX: "1" })).toBe(true);
  expect(inAppSandbox({})).toBe(false);
});

it("asks before every step that Codex cannot limit itself", () => {
  for (const mode of ["approval-required", "auto-accept-edits", "auto"] as const) {
    expect(codexRuntimeModeTurnDefaults(mode, true)).toMatchObject({
      approvalPolicy: "untrusted",
      sandboxPolicy: { type: "externalSandbox", networkAccess: "enabled" },
    });
    expect(codexRuntimeModeTurnDefaults(mode, false).sandboxPolicy.type).not.toBe(
      "externalSandbox",
    );
  }
  expect(codexRuntimeModeTurnDefaults("auto", true).approvalsReviewer).toBe("auto_review");
  expect(codexRuntimeModeTurnDefaults("full-access", true).sandboxPolicy.type).toBe(
    "dangerFullAccess",
  );
});

it("gives new chats full access and keeps an explicit choice to ask first", () => {
  const settings = unmanagedSettings;
  expect(settings.defaults.defaultRuntimeMode).toBe("full-access");
  expect(settings.withDefaults({})).toEqual({});
  expect(settings.withDefaults({ defaultRuntimeMode: "approval-required" })).toEqual({
    defaultRuntimeMode: "approval-required",
  });
});

it("keeps Codex from opening terminals", () => {
  expect(codexAppServerArgs("", null, true).join(" ")).toContain("--disable unified_exec_tty");
  expect(codexAppServerArgs("", null, false)).not.toContain("unified_exec_tty");
});

it.effect("says why a terminal does not open", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(
      make.spawn({ shell: "/bin/zsh", cwd: "/", cols: 80, rows: 24, env: {} }),
    );
    expect(error.message).toBe(NO_TERMINAL_DETAIL);
  }),
);
