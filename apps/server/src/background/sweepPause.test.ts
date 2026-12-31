import { assert, it } from "@effect/vitest";
import type { HostPowerSnapshot } from "@t3tools/contracts/background";
import { AuthSessionId, RpcClientId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSettings from "../serverSettings.ts";
import * as BackgroundPolicy from "./BackgroundPolicy.ts";
import * as HostPowerMonitor from "./HostPowerMonitor.ts";
import { makeSweepPause } from "./sweepPause.ts";

const now = DateTime.makeUnsafe("2026-05-13T00:00:00.000Z");
const hostPower: HostPowerSnapshot = {
  source: "unknown",
  idle: "unknown",
  idleSeconds: null,
  locked: "unknown",
  suspended: false,
  onBattery: "unknown",
  lowPowerMode: "unknown",
  thermalState: "unknown",
  stale: true,
  updatedAt: now,
};
const layerHostPower = Layer.succeed(HostPowerMonitor.HostPowerMonitor, {
  snapshot: Effect.succeed(hostPower),
  report: () => Effect.void,
  streamChanges: Stream.never,
});
const layerPolicy = BackgroundPolicy.layer.pipe(
  Layer.provide(layerHostPower),
  Layer.provide(ServerSettings.layerTest()),
);

const minutesUntilNext = (used: (minute: number) => boolean) =>
  Effect.gen(function* () {
    const policy = yield* BackgroundPolicy.BackgroundPolicy;
    const pause = yield* makeSweepPause;
    const waiting = yield* Effect.forkChild(pause);
    let minute = 0;
    while (waiting.pollUnsafe() === undefined) {
      minute++;
      yield* policy.reportClientActivity(AuthSessionId.make("session"), RpcClientId.make(1), {
        clientId: "client",
        clientKind: "web",
        visible: true,
        focused: true,
        recentlyInteracted: used(minute),
        scopes: [],
        ttlMs: 120_000,
        observedAt: now,
      });
      yield* TestClock.adjust("1 minute");
    }
    yield* Fiber.join(waiting);
    return minute;
  }).pipe(Effect.provide(layerPolicy));

it.effect("sweeps each minute in use, each five at rest, and within a minute of a return", () =>
  Effect.gen(function* () {
    assert.equal(yield* minutesUntilNext(() => true), 1);
    assert.equal(yield* minutesUntilNext(() => false), 5);
    assert.equal(yield* minutesUntilNext((minute) => minute >= 3), 3);
  }),
);
