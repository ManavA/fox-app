import type {
  DesktopComputerCommand,
  DesktopComputerEvent,
} from "@t3tools/contracts/computerControl";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as DesktopComputerChannel from "../computerControl/DesktopComputerChannel.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SuperAgentMode from "./SuperAgentMode.ts";

const setup = Effect.fnUntraced(function* (
  options: {
    readonly kept?: boolean | "silent";
    readonly click?: boolean;
    readonly untilQuit?: true;
    readonly available?: boolean;
    readonly maxRuntimeMode?: "auto" | "full-access";
  } = {},
) {
  const { kept = false, click = true, untilQuit, available = true, maxRuntimeMode } = options;
  const events = yield* PubSub.unbounded<DesktopComputerEvent>();
  const sent: Array<DesktopComputerCommand> = [];
  const base = yield* ServerSettings.ServerSettingsService.pipe(
    Effect.provide(ServerSettings.layerTest()),
  );
  const channel = { available };
  const mode = yield* SuperAgentMode.make.pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.succeed(DesktopComputerChannel.DesktopComputerChannel, {
          get available() {
            return channel.available;
          },
          events,
          send: (command) =>
            Effect.gen(function* () {
              sent.push(command);
              if (command.type !== "checkSuperAgent" || kept === "silent") return;
              yield* PubSub.publish(events, {
                type: "superAgent",
                on: command.ask ? click : kept,
                asked: command.ask,
                ...(untilQuit === undefined ? {} : { untilQuit }),
              });
            }),
        }),
        Layer.succeed(ServerSettings.ServerSettingsService, {
          ...base,
          ...(maxRuntimeMode === undefined
            ? {}
            : {
                managedPolicy: {
                  organization: "Example Corp",
                  lockedSettings: [],
                  limits: { maxRuntimeMode },
                },
              }),
        }),
      ),
    ),
  );
  const quit = Effect.suspend(() => {
    channel.available = false;
    return PubSub.publish(events, { type: "stop" });
  });
  return { mode, events, sent, quit };
});

it.effect("is off until the person says yes, and off again at once", () =>
  Effect.gen(function* () {
    const { mode, sent } = yield* setup();
    const seen: Array<boolean> = [];
    yield* mode.values.pipe(
      Stream.runForEach((on) => Effect.sync(() => seen.push(on))),
      Effect.forkScoped({ startImmediately: true }),
    );
    expect(yield* mode.active).toBe(false);
    expect(yield* mode.turnOn).toEqual({ availability: "ready", on: true });
    yield* Effect.yieldNow;
    expect(yield* mode.turnOff).toEqual({ availability: "ready", on: false });
    yield* Effect.yieldNow;
    expect(seen).toEqual([false, true, false]);
    expect(sent.at(-1)).toEqual({ type: "forgetSuperAgent" });
  }).pipe(Effect.scoped),
);

it.effect("stays off after Cancel, and on after a restart with a kept yes", () =>
  Effect.gen(function* () {
    const cancelled = yield* setup({ click: false });
    expect((yield* cancelled.mode.turnOn).on).toBe(false);
    const kept = yield* setup({ kept: true });
    expect(yield* kept.mode.active).toBe(true);
    yield* kept.mode.turnOn;
    expect(kept.sent).toEqual([{ type: "checkSuperAgent", ask: false }]);
  }).pipe(Effect.scoped),
);

it.effect("says when it ends with the desktop app", () =>
  Effect.gen(function* () {
    const { mode } = yield* setup({ untilQuit: true });
    expect(yield* mode.turnOn).toEqual({ availability: "ready", on: true, untilQuit: true });
  }).pipe(Effect.scoped),
);

it.effect("ends with the desktop app only when the yes could not be kept", () =>
  Effect.gen(function* () {
    for (const untilQuit of [true, undefined] as const) {
      const { mode, quit } = yield* setup(untilQuit ? { untilQuit } : {});
      yield* mode.turnOn;
      yield* quit;
      yield* Effect.yieldNow;
      expect(yield* mode.active).toBe(untilQuit === undefined);
      expect((yield* mode.status).availability).toBe("no-desktop-app");
    }
  }).pipe(Effect.scoped),
);

it.effect("never turns on above an organization's limit or without the desktop app", () =>
  Effect.gen(function* () {
    const managed = yield* setup({ kept: true, maxRuntimeMode: "auto" });
    expect(yield* managed.mode.active).toBe(false);
    expect((yield* Effect.flip(managed.mode.turnOn)).message).toContain("Example Corp");
    const allowed = yield* setup({ kept: true, maxRuntimeMode: "full-access" });
    expect(yield* allowed.mode.active).toBe(true);
    const headless = yield* setup({ kept: true, available: false });
    expect(yield* headless.mode.turnOn).toEqual({ availability: "no-desktop-app", on: false });
    expect([...managed.sent, ...headless.sent]).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("does not hold agents up when the desktop app never answers", () =>
  Effect.gen(function* () {
    const { mode } = yield* setup({ kept: "silent" });
    const reading = yield* Effect.forkChild(mode.active, { startImmediately: true });
    yield* TestClock.adjust("5 seconds");
    expect(yield* Fiber.join(reading)).toBe(false);
  }).pipe(Effect.scoped),
);
