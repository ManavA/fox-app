import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as DesktopComputerHost from "./DesktopComputerHost.ts";

const setup = Effect.fnUntraced(function* (
  options: { readonly offNoted?: boolean; readonly answering?: Effect.Effect<void> } = {},
) {
  const calls: Array<string> = [];
  let stop = () => {};
  let act: ((action: "pause" | "resume" | "stop") => void) | undefined;
  let failToShow = false;
  const answer = yield* Deferred.make<boolean>();
  const host = yield* DesktopComputerHost.makeWith({
    show: (title, onStop, superAgent) =>
      Effect.suspend(() => {
        stop = onStop;
        calls.push(`show ${title}${superAgent ? " in Super agent mode" : ""}`);
        return failToShow ? Effect.fail("No display") : Effect.void;
      }),
    nameApp: (app) => calls.push(`name ${app}`),
    setPaused: (paused) => calls.push(paused ? "pause" : "go on"),
    hide: () => calls.push("hide"),
    recording: {
      show: (onAction) =>
        Effect.suspend(() => {
          act = onAction;
          return failToShow ? Effect.fail("No display") : Effect.void;
        }),
      setPaused: (paused) => Effect.sync(() => calls.push(`recording ${paused}`)),
      hide: () => {
        act = undefined;
      },
    },
    approval: {
      read: Effect.succeed(false),
      ask: Effect.andThen(
        Effect.sync(() => calls.push("ask")),
        Deferred.await(answer),
      ),
      allowFromPage: Effect.void,
      forget: Effect.sync(() => calls.push("forget")),
    },
    superAgent: {
      read: Effect.succeed(true),
      ask: Effect.andThen(
        Effect.sync(() => calls.push("ask super")),
        Effect.succeed(options.answering !== undefined),
      ),
      forget: Effect.sync(() => calls.push("forget super")),
      ...(options.answering === undefined
        ? {}
        : { untilQuit: Effect.as(options.answering, false) }),
    },
    superAgentOff: {
      note: Effect.sync(() => calls.push("note off")),
      noted: Effect.succeed(options.offNoted === true),
    },
    helpWithPermission: ({ permission, help }) =>
      Effect.andThen(
        Effect.sync(() => calls.push(`${help} ${permission}`)),
        Effect.never,
      ),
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
    answer,
    pressStop: () => stop(),
    pressSign: () => act,
    breakDisplay: () => {
      failToShow = true;
    },
  };
});

it.effect("reports the indicator only once it is on the screen, and passes Stop on", () =>
  Effect.gen(function* () {
    const { host, calls, lines, pressStop } = yield* setup();
    yield* host.handleCommandLine('{"type":"showIndicator","title":"Fix the menu"}');
    expect(calls).toEqual(["show Fix the menu"]);
    expect(lines).toEqual(['{"type":"indicatorShown"}\n']);
    expect(yield* host.inUse).toBe(true);
    yield* host.handleCommandLine('{"type":"nameApp","app":"Notes"}');
    expect(calls.at(-1)).toBe("name Notes");
    yield* host.handleCommandLine('{"type":"setPaused","paused":true}');
    yield* host.handleCommandLine('{"type":"setPaused","paused":false}');
    expect(calls.slice(-2)).toEqual(["pause", "go on"]);
    pressStop();
    yield* Effect.yieldNow;
    expect(calls.at(-1)).toBe("hide");
    expect(yield* host.inUse).toBe(false);
    expect(lines.at(-1)).toBe('{"type":"stop"}\n');
  }).pipe(Effect.scoped),
);

it.effect("shows the recording sign until it is told to hide it, and passes its buttons on", () =>
  Effect.gen(function* () {
    const { host, calls, lines, pressSign, breakDisplay } = yield* setup();
    yield* host.handleCommandLine('{"type":"showRecording"}');
    expect(lines).toEqual(['{"type":"recordingShown"}\n']);
    pressSign()?.("pause");
    yield* Effect.yieldNow;
    expect(lines.at(-1)).toBe('{"type":"recording","action":"pause"}\n');
    yield* host.handleCommandLine('{"type":"setRecording","paused":true}');
    expect(calls.at(-1)).toBe("recording true");
    yield* host.handleCommandLine('{"type":"hideRecording"}');
    expect(pressSign()).toBeUndefined();
    breakDisplay();
    yield* host.handleCommandLine('{"type":"showRecording"}');
    expect(lines).toHaveLength(2);
    expect(pressSign()).toBeUndefined();
  }).pipe(Effect.scoped),
);

it.effect("does not claim an indicator that could not be shown", () =>
  Effect.gen(function* () {
    const { host, calls, lines, breakDisplay } = yield* setup();
    breakDisplay();
    yield* host.handleCommandLine('{"type":"showIndicator","title":"Fix the menu"}');
    expect(lines).toEqual([]);
    expect(calls.at(-1)).toBe("hide");
  }).pipe(Effect.scoped),
);

it.effect("hides the indicator when the server goes away", () =>
  Effect.gen(function* () {
    const { host, calls, reading } = yield* setup();
    yield* host.handleCommandLine('{"type":"showIndicator","title":"Fix the menu"}');
    yield* Fiber.interrupt(reading);
    expect(calls.at(-1)).toBe("hide");
  }).pipe(Effect.scoped),
);

it.effect("helps with a permission without holding up Stop, and ignores unknown lines", () =>
  Effect.gen(function* () {
    const { host, calls } = yield* setup();
    yield* host.handleCommandLine(
      '{"type":"helpWithPermission","permission":"accessibility","help":"ask"}',
    );
    yield* host.handleCommandLine('{"type":"later"}');
    yield* host.handleCommandLine('{"type":"hideIndicator"}');
    yield* Effect.yieldNow;
    expect(calls).toContain("ask accessibility");
    expect(calls).toContain("hide");
  }).pipe(Effect.scoped),
);

it.effect("asks once, answers after the click, and still takes other commands meanwhile", () =>
  Effect.gen(function* () {
    const { host, calls, lines, answer } = yield* setup();
    yield* host.handleCommandLine('{"type":"checkApproval","ask":false}');
    yield* Effect.yieldNow;
    expect(lines).toEqual(['{"type":"approval","approved":false,"asked":false}\n']);
    yield* host.handleCommandLine('{"type":"checkApproval","ask":true}');
    yield* host.handleCommandLine('{"type":"checkApproval","ask":true}');
    yield* host.handleCommandLine('{"type":"hideIndicator"}');
    yield* Effect.yieldNow;
    expect(calls).toEqual(["hide", "ask"]);
    expect(lines).toHaveLength(1);
    yield* Deferred.succeed(answer, true);
    yield* Effect.yieldNow;
    yield* Effect.yieldNow;
    expect(lines.at(-1)).toBe('{"type":"approval","approved":true,"asked":true}\n');
    yield* host.handleCommandLine('{"type":"forgetApproval"}');
    expect(calls.at(-1)).toBe("forget");
  }).pipe(Effect.scoped),
);

it.effect("keeps Super agent mode's approval apart, and shows the mode in the indicator", () =>
  Effect.gen(function* () {
    const { host, calls, lines } = yield* setup();
    yield* host.handleCommandLine('{"type":"checkSuperAgent","ask":false}');
    yield* host.handleCommandLine('{"type":"checkSuperAgent","ask":true,"turn":3}');
    yield* Effect.yieldNow;
    yield* Effect.yieldNow;
    expect(lines).toEqual([
      '{"type":"superAgent","on":true,"asked":false}\n',
      '{"type":"superAgent","on":false,"asked":true,"turn":3}\n',
    ]);
    yield* host.handleCommandLine('{"type":"forgetSuperAgent"}');
    yield* host.handleCommandLine(
      '{"type":"showIndicator","title":"Fix the menu","superAgent":true}',
    );
    expect(calls).toEqual(["ask super", "forget super", "show Fix the menu in Super agent mode"]);
  }).pipe(Effect.scoped),
);

it.effect("turns Super agent mode off without the server, and tells it when it hears", () =>
  Effect.gen(function* () {
    const { host, calls, lines } = yield* setup();
    yield* host.turnOffSuperAgent;
    expect(calls).toEqual(["forget super", "note off"]);
    expect(lines).toEqual(['{"type":"superAgent","on":false,"asked":false,"off":true}\n']);
  }).pipe(Effect.scoped),
);

it.effect("says no more yes after a turn off, whenever the person agreed", () =>
  Effect.gen(function* () {
    for (const by of ["app", "server"] as const) {
      const answering = yield* Deferred.make<void>();
      const { host, lines } = yield* setup({ answering: Deferred.await(answering) });
      yield* host.handleCommandLine('{"type":"checkSuperAgent","ask":true,"turn":0}');
      // The yes is given, and its answer is still on the way.
      yield* TestClock.adjust("1 second");
      yield* by === "app"
        ? host.turnOffSuperAgent
        : host.handleCommandLine('{"type":"forgetSuperAgent"}');
      yield* Deferred.succeed(answering, undefined);
      yield* TestClock.adjust("1 second");
      expect(lines).toContain('{"type":"superAgent","on":false,"asked":true,"turn":0}\n');
      expect(lines.join("")).not.toContain('"on":true');
    }
  }).pipe(Effect.scoped),
);

it.effect("ends a kept yes at its start when the mode was turned off without this app", () =>
  Effect.gen(function* () {
    expect((yield* setup({ offNoted: true })).calls).toEqual(["forget super"]);
    expect((yield* setup()).calls).toEqual([]);
  }).pipe(Effect.scoped),
);
