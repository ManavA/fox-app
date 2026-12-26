import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import { helpWithMacPermission } from "./MacPermissionHelp.ts";

const run = (
  input: Parameters<ReturnType<typeof helpWithMacPermission>>[0],
  foxHasFocus: boolean,
) => {
  const calls: Array<string> = [];
  const log = (call: string) => Effect.sync(() => void calls.push(call));
  const help = helpWithMacPermission({
    askForAccessibility: log("ask for accessibility"),
    foxHasFocus: () => foxHasFocus,
    openSettings: (permission) => log(`settings ${permission}`),
    showInFinder: log("finder"),
    restart: log("restart"),
  });
  return Effect.gen(function* () {
    const running = yield* Effect.forkChild(help(input), { startImmediately: true });
    yield* TestClock.adjust("5 seconds");
    yield* Fiber.join(running);
    return calls;
  });
};

it.effect.each([
  {
    // The helper has already asked for screen recording.
    input: { permission: "screen_recording", help: "ask" },
    prompt: [],
    noPrompt: ["settings screen-recording"],
  },
  {
    input: { permission: "accessibility", help: "ask" },
    prompt: ["ask for accessibility"],
    noPrompt: ["ask for accessibility", "settings accessibility"],
  },
  {
    input: { permission: "accessibility", help: "settings" },
    prompt: ["settings accessibility"],
    noPrompt: ["settings accessibility"],
  },
  {
    input: { permission: "accessibility", help: "finder" },
    prompt: ["finder"],
    noPrompt: ["finder"],
  },
  {
    input: { permission: "screen_recording", help: "restart" },
    prompt: ["restart"],
    noPrompt: ["restart"],
  },
] as const)("$input.help $input.permission", ({ input, prompt, noPrompt }) =>
  Effect.gen(function* () {
    // Apple's request takes the focus from Fox. Fox keeps it when macOS does not ask again.
    expect(yield* run(input, false)).toEqual(prompt);
    expect(yield* run(input, true)).toEqual(noPrompt);
  }),
);
