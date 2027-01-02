import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import { vi } from "vite-plus/test";

const native = vi.hoisted(() => ({ beep: vi.fn(), microphone: "not-determined" }));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Electron is absent from unit tests.
vi.mock("electron", () => ({
  shell: { beep: native.beep },
  systemPreferences: { getMediaAccessStatus: () => native.microphone },
}));

import { playAlertSound } from "./alertSound.ts";

it.effect("beeps itself only while macOS could still ask for the microphone", () =>
  Effect.gen(function* () {
    const play = (platform: NodeJS.Platform) =>
      playAlertSound.handler(undefined).pipe(Effect.provideService(HostProcess.Platform, platform));
    assert.isFalse(yield* play("linux"));
    native.microphone = "granted";
    assert.isFalse(yield* play("darwin"));
    assert.equal(native.beep.mock.calls.length, 0);
    native.microphone = "not-determined";
    assert.isTrue(yield* play("darwin"));
    assert.equal(native.beep.mock.calls.length, 1);
  }),
);
