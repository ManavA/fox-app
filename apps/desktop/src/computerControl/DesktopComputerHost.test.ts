import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";

import * as DesktopComputerHost from "./DesktopComputerHost.ts";

const setup = Effect.gen(function* () {
  const calls: Array<string> = [];
  let stop = () => {};
  let failToShow = false;
  const host = yield* DesktopComputerHost.makeWith({
    show: (title, onStop) =>
      Effect.suspend(() => {
        stop = onStop;
        calls.push(`show ${title}`);
        return failToShow ? Effect.fail("No display") : Effect.void;
      }),
    hide: () => calls.push("hide"),
    openPermission: (permission) => Effect.sync(() => calls.push(`open ${permission}`)),
  });
  const lines: Array<string> = [];
  const reading = yield* host.events.pipe(
    Stream.decodeText(),
    Stream.runForEach((line) => Effect.sync(() => lines.push(line))),
    Effect.forkChild({ startImmediately: true }),
  );
  return {
    host,
    calls,
    lines,
    reading,
    pressStop: () => stop(),
    breakDisplay: () => {
      failToShow = true;
    },
  };
});

it.effect("reports the indicator only once it is on the screen, and passes Stop on", () =>
  Effect.gen(function* () {
    const { host, calls, lines, pressStop } = yield* setup;
    yield* host.handleCommandLine('{"type":"showIndicator","title":"Fix the menu"}');
    expect(calls).toEqual(["show Fix the menu"]);
    expect(lines).toEqual(['{"type":"indicatorShown"}\n']);
    pressStop();
    yield* Effect.yieldNow;
    expect(calls.at(-1)).toBe("hide");
    expect(lines.at(-1)).toBe('{"type":"stop"}\n');
  }).pipe(Effect.scoped),
);

it.effect("does not claim an indicator that could not be shown", () =>
  Effect.gen(function* () {
    const { host, calls, lines, breakDisplay } = yield* setup;
    breakDisplay();
    yield* host.handleCommandLine('{"type":"showIndicator","title":"Fix the menu"}');
    expect(lines).toEqual([]);
    expect(calls.at(-1)).toBe("hide");
  }).pipe(Effect.scoped),
);

it.effect("hides the indicator when the server goes away", () =>
  Effect.gen(function* () {
    const { host, calls, reading } = yield* setup;
    yield* host.handleCommandLine('{"type":"showIndicator","title":"Fix the menu"}');
    yield* Fiber.interrupt(reading);
    expect(calls.at(-1)).toBe("hide");
  }).pipe(Effect.scoped),
);

it.effect("opens system pages and ignores lines it does not know", () =>
  Effect.gen(function* () {
    const { host, calls } = yield* setup;
    yield* host.handleCommandLine('{"type":"openPermission","permission":"accessibility"}');
    yield* host.handleCommandLine('{"type":"later"}');
    expect(calls).toEqual(["open accessibility"]);
  }).pipe(Effect.scoped),
);
