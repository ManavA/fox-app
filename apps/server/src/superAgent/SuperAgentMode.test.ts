import type {
  DesktopComputerCommand,
  DesktopComputerEvent,
} from "@t3tools/contracts/computerControl";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { ServerConfig } from "../config.ts";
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
    readonly files?: Set<string>;
    /** Holds up the removal of the off note. */
    readonly removing?: Effect.Effect<void>;
    readonly forgetting?: Effect.Effect<void>;
  } = {},
) {
  const { kept = false, click = true, untilQuit, available = true, maxRuntimeMode } = options;
  const events = yield* PubSub.unbounded<DesktopComputerEvent>();
  const sent: Array<DesktopComputerCommand> = [];
  const base = yield* ServerSettings.ServerSettingsService.pipe(
    Effect.provide(ServerSettings.layerTest()),
  );
  const channel = { available };
  const files = options.files ?? new Set<string>();
  const mode = yield* SuperAgentMode.makeWith(options.forgetting ?? Effect.void).pipe(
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
                ...(command.turn === undefined ? {} : { turn: command.turn }),
                ...(untilQuit === undefined ? {} : { untilQuit }),
              });
            }),
        }),
        FileSystem.layerNoop({
          exists: (path) => Effect.succeed(files.has(path)),
          writeFileString: (path) => Effect.sync(() => void files.add(path)),
          remove: (path) =>
            Effect.andThen(
              options.removing ?? Effect.void,
              Effect.sync(() => void files.delete(path)),
            ),
        }),
        Layer.succeed(ServerConfig, { stateDir: "/state" } as never),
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
  return { mode, events, sent, quit, files };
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

it.effect("ends the secret of every app with a turn off, also without the app", () =>
  Effect.gen(function* () {
    let ended = 0;
    const forgetting = Effect.sync(() => void (ended += 1));
    const { mode } = yield* setup({ forgetting, available: false });
    expect(ended).toBe(0);
    yield* mode.turnOff;
    expect(ended).toBe(1);
  }).pipe(Effect.scoped),
);

it.live("has the helper of the app remove both secrets", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const folder = yield* fileSystem.makeTempDirectoryScoped();
    const helper = `${folder}/helper`;
    yield* fileSystem.writeFileString(
      helper,
      `#!/bin/sh\ncat > /dev/null\necho "$@" >> "${folder}/log"\n`,
      { mode: 0o755 },
    );
    const run = (platform: NodeJS.Platform) =>
      SuperAgentMode.forgetSecrets.pipe(
        Effect.provideService(ServerConfig, { computerControlPath: helper } as never),
        Effect.provideService(HostProcess.Platform, platform),
      );
    yield* run("linux");
    expect(yield* fileSystem.exists(`${folder}/log`)).toBe(false);
    yield* run("darwin");
    expect(yield* fileSystem.readFileString(`${folder}/log`)).toBe(
      "--approval remove super-agent\n--approval remove super-agent-native\n",
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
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

it.effect("stays off after every restart when it was turned off without the desktop app", () =>
  Effect.gen(function* () {
    const first = yield* setup({ kept: true });
    expect(yield* first.mode.active).toBe(true);
    yield* first.quit;
    yield* Effect.yieldNow;
    expect(yield* first.mode.active).toBe(true);
    for (const app of ["", "native-"]) first.files.add(`/state/${app}super-agent-approval.bin`);
    expect((yield* first.mode.turnOff).on).toBe(false);
    // So that nothing comes back when only the note is deleted.
    expect([...first.files]).toEqual(["/state/super-agent-off"]);
    for (let start = 0; start < 2; start++) {
      const next = yield* setup({ kept: true, files: first.files });
      expect(yield* next.mode.active).toBe(false);
      expect(next.sent).toEqual([{ type: "forgetSuperAgent" }]);
      // The app can find its kept yes later, when it has the key.
      yield* PubSub.publish(next.events, { type: "superAgent", on: true, asked: false });
      yield* Effect.yieldNow;
      expect(yield* next.mode.active).toBe(false);
    }
    const again = yield* setup({ files: first.files });
    expect((yield* again.mode.turnOn).on).toBe(true);
    const last = yield* setup({ kept: true, files: first.files });
    expect(yield* last.mode.active).toBe(true);
  }).pipe(Effect.scoped),
);

it.effect("a turn off wins over a question that is still open", () =>
  Effect.gen(function* () {
    const { mode, events, sent } = yield* setup({ kept: "silent" });
    yield* TestClock.adjust("5 seconds");
    const asking = yield* Effect.forkChild(mode.turnOn, { startImmediately: true });
    yield* mode.turnOff;
    yield* PubSub.publish(events, { type: "superAgent", on: true, asked: true, turn: 0 });
    expect((yield* Fiber.join(asking)).on).toBe(false);
    yield* Effect.yieldNow;
    expect(yield* mode.active).toBe(false);
    expect(sent.at(-1)).toEqual({ type: "forgetSuperAgent" });
  }).pipe(Effect.scoped),
);

it.effect("stops waiting for the person when the desktop app is gone", () =>
  Effect.gen(function* () {
    const { mode, quit } = yield* setup({ kept: "silent" });
    yield* TestClock.adjust("5 seconds");
    const asking = yield* Effect.forkChild(mode.turnOn, { startImmediately: true });
    yield* quit;
    expect((yield* Fiber.join(asking)).on).toBe(false);
  }).pipe(Effect.scoped),
);

it.effect("a yes counts when the page that asked is gone", () =>
  Effect.gen(function* () {
    const { mode, events } = yield* setup({ kept: "silent" });
    yield* TestClock.adjust("5 seconds");
    const asking = yield* Effect.forkChild(mode.turnOn, { startImmediately: true });
    yield* Fiber.interrupt(asking);
    yield* PubSub.publish(events, { type: "superAgent", on: true, asked: true, turn: 0 });
    yield* Effect.yieldNow;
    expect(yield* mode.active).toBe(true);
  }).pipe(Effect.scoped),
);

it.effect("an off of the desktop app counts at once, and its later yes counts again", () =>
  Effect.gen(function* () {
    const { mode, events, files } = yield* setup({ kept: true });
    expect(yield* mode.active).toBe(true);
    files.add("/state/super-agent-off");
    yield* PubSub.publish(events, { type: "superAgent", on: false, asked: false, off: true });
    yield* Effect.yieldNow;
    expect(yield* mode.active).toBe(false);
    expect((yield* mode.turnOn).on).toBe(true);
    expect(files.size).toBe(0);
  }).pipe(Effect.scoped),
);

it.effect("a turn off wins while an earlier yes is still being saved", () =>
  Effect.gen(function* () {
    for (const by of ["server", "app"] as const) {
      const removing = yield* Deferred.make<void>();
      const { mode, events, files } = yield* setup({
        kept: "silent",
        removing: Deferred.await(removing),
      });
      yield* TestClock.adjust("5 seconds");
      const asking = yield* Effect.forkChild(mode.turnOn, { startImmediately: true });
      yield* PubSub.publish(events, { type: "superAgent", on: true, asked: true, turn: 0 });
      yield* Effect.yieldNow;
      const turningOff =
        by === "server"
          ? yield* Effect.forkChild(mode.turnOff, { startImmediately: true })
          : undefined;
      if (by === "app") {
        yield* PubSub.publish(events, { type: "superAgent", on: false, asked: false, off: true });
      }
      yield* Deferred.succeed(removing, undefined);
      if (turningOff !== undefined) yield* Fiber.join(turningOff);
      yield* Fiber.join(asking);
      yield* TestClock.adjust("1 second");
      expect(yield* mode.active).toBe(false);
      expect([...files]).toEqual(["/state/super-agent-off"]);
    }
  }).pipe(Effect.scoped),
);

it.effect("an answer counts only for the question that came after the last turn off", () =>
  Effect.gen(function* () {
    const { mode, events, sent, files } = yield* setup({ kept: "silent" });
    yield* TestClock.adjust("5 seconds");
    const first = yield* Effect.forkChild(mode.turnOn, { startImmediately: true });
    yield* mode.turnOff;
    // Nobody waits for the old question any more.
    expect((yield* Fiber.join(first)).on).toBe(false);
    const second = yield* Effect.forkChild(mode.turnOn, { startImmediately: true });
    yield* PubSub.publish(events, { type: "superAgent", on: true, asked: true, turn: 0 });
    yield* Effect.yieldNow;
    expect(yield* mode.active).toBe(false);
    expect(files.size).toBe(1);
    expect(sent.at(-1)).toEqual({ type: "checkSuperAgent", ask: true, turn: 1 });
    yield* PubSub.publish(events, { type: "superAgent", on: true, asked: true, turn: 1 });
    expect((yield* Fiber.join(second)).on).toBe(true);
  }).pipe(Effect.scoped),
);

it.effect("an off of the desktop app takes the open question back and holds after a restart", () =>
  Effect.gen(function* () {
    const { mode, events, files } = yield* setup({ kept: "silent" });
    yield* TestClock.adjust("5 seconds");
    const asking = yield* Effect.forkChild(mode.turnOn, { startImmediately: true });
    yield* PubSub.publish(events, { type: "superAgent", on: false, asked: false, off: true });
    yield* PubSub.publish(events, { type: "superAgent", on: true, asked: true, turn: 0 });
    yield* Effect.yieldNow;
    expect((yield* Fiber.join(asking)).on).toBe(false);
    expect([...files]).toEqual(["/state/super-agent-off"]);
  }).pipe(Effect.scoped),
);
