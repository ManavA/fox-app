import { assert, describe, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";

import * as DesktopUpdatePolicy from "./DesktopUpdatePolicy.ts";
import * as DesktopUpdates from "./DesktopUpdates.ts";
import { flushCallbacks, makeHarness, type UpdatesHarnessOptions } from "./updatesTestHarness.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** A computer with a person, work and a recording that a test can switch, and no release policy key. */
const makeComputer = (options: UpdatesHarnessOptions = {}) => {
  const computer = { idleSeconds: 0, working: false, terminal: false, recording: false };
  const asked: Array<"look" | "hold" | undefined> = [];
  let asleep: Deferred.Deferred<void> | undefined;
  const installed = Deferred.makeUnsafe<void>();
  const harness = makeHarness({
    quitAndInstall: Deferred.succeed(installed, undefined).pipe(Effect.asVoid),
    systemIdle: Effect.suspend(() =>
      (asleep === undefined ? Effect.void : Deferred.await(asleep)).pipe(
        Effect.andThen(Effect.sync(() => computer.idleSeconds)),
      ),
    ),
    whileIdle: (operation, gap) =>
      Effect.gen(function* () {
        asked.push(gap);
        if (computer.working || (computer.terminal && gap === undefined)) {
          return { outcome: "busy", blockers: [{ kind: "chat", title: "Work" }] } as const;
        }
        yield* operation;
        return { outcome: "switched" } as const;
      }),
    ...options,
  });
  const offer = Effect.gen(function* () {
    harness.emit("update-available", { version: "1.2.4" });
    yield* flushCallbacks;
  });
  const download = Effect.gen(function* () {
    harness.emit("update-downloaded", { version: "1.2.4" });
    yield* flushCallbacks;
  });
  const start = Effect.gen(function* () {
    const updates = yield* DesktopUpdates.DesktopUpdates;
    yield* updates.setRecordingCheck(Effect.sync(() => computer.recording));
    yield* updates.configure;
    return updates;
  });
  const sleep = (duration: number) =>
    Effect.gen(function* () {
      const wake = yield* Deferred.make<void>();
      asleep = wake;
      yield* TestClock.adjust(duration);
      asleep = undefined;
      yield* Deferred.succeed(wake, undefined);
      yield* TestClock.adjust("10 seconds");
    });
  const minutesLeft = Effect.gen(function* () {
    const updates = yield* DesktopUpdates.DesktopUpdates;
    const until = (yield* updates.getState).schedule?.countdownUntil;
    return until === undefined ? undefined : (until - (yield* Clock.currentTimeMillis)) / MINUTE;
  });
  const run = <A, E>(test: Effect.Effect<A, E, DesktopUpdates.DesktopUpdates | Scope.Scope>) =>
    Effect.scoped(test).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  return { computer, asked, harness, installed, offer, download, start, sleep, minutesLeft, run };
};

const assertFreshCountdown = (minutes: number | undefined) => {
  assert.isDefined(minutes);
  assert.isAbove(minutes!, 9);
  assert.isAtMost(minutes!, 10);
};

describe("when an update installs by itself", () => {
  it.effect("within a day and after a countdown, without a release policy key", () => {
    const { harness, installed, offer, download, start, minutesLeft, run } = makeComputer();
    return run(
      Effect.gen(function* () {
        yield* start;
        yield* offer;
        yield* download;
        yield* TestClock.adjust(23 * HOUR);
        assert.isUndefined(yield* minutesLeft);
        yield* TestClock.adjust(HOUR);
        assertFreshCountdown(yield* minutesLeft);
        assert.equal(harness.quitAndInstalls(), 0);
        yield* TestClock.adjust(10 * MINUTE + 5_000);
        yield* Deferred.await(installed);
      }),
    );
  });

  it.effect(
    "only after ten minutes when the deadline passed during sleep, and never in running work",
    () => {
      const { computer, harness, installed, offer, download, start, sleep, minutesLeft, run } =
        makeComputer();
      return run(
        Effect.gen(function* () {
          yield* start;
          yield* offer;
          yield* download;
          yield* TestClock.adjust(HOUR);
          computer.working = true;
          yield* sleep(40 * HOUR);
          assert.equal(harness.quitAndInstalls(), 0);
          assertFreshCountdown(yield* minutesLeft);

          yield* TestClock.adjust(5 * HOUR);
          assert.equal(harness.quitAndInstalls(), 0);
          computer.working = false;
          yield* TestClock.adjust("10 seconds");
          assert.equal(harness.quitAndInstalls(), 0);
          assert.isAtMost((yield* minutesLeft)!, 1);
          yield* TestClock.adjust(MINUTE + 5_000);
          yield* Deferred.await(installed);
        }),
      );
    },
  );

  it.effect("in the first gap between turns once the day is over, while new turns wait", () => {
    const { computer, asked, harness, installed, offer, download, start, minutesLeft, run } =
      makeComputer();
    return run(
      Effect.gen(function* () {
        const updates = yield* start;
        yield* offer;
        yield* download;
        computer.working = true;
        yield* TestClock.adjust(24 * HOUR + 5 * MINUTE);
        assert.equal(asked.at(-1), "look");
        assert.notInclude(asked, "hold");
        yield* TestClock.adjust(6 * MINUTE);
        assert.equal(asked.at(-1), "hold");
        assert.deepEqual((yield* updates.getState).schedule?.blockers, [
          { kind: "chat", title: "Work" },
        ]);

        computer.working = false;
        yield* TestClock.adjust("5 seconds");
        assert.equal(harness.quitAndInstalls(), 0);
        assert.isAtMost((yield* minutesLeft)!, 1);
        const before = asked.length;
        yield* TestClock.adjust("50 seconds");
        assert.deepEqual([...new Set(asked.slice(before))], ["hold"]);
        yield* TestClock.adjust("15 seconds");
        yield* Deferred.await(installed);
      }),
    );
  });

  it.effect("over an open terminal once the day is over, but not before", () => {
    const { computer, harness, installed, offer, download, start, run } = makeComputer();
    return run(
      Effect.gen(function* () {
        yield* start;
        yield* offer;
        yield* download;
        computer.terminal = true;
        computer.idleSeconds = 3600;
        yield* TestClock.adjust(24 * HOUR);
        assert.equal(harness.quitAndInstalls(), 0);
        yield* TestClock.adjust(10 * MINUTE + 5_000);
        yield* Deferred.await(installed);
      }),
    );
  });

  it.effect("after a new countdown when the computer slept through the first one", () => {
    const { harness, offer, download, start, sleep, minutesLeft, run } = makeComputer();
    return run(
      Effect.gen(function* () {
        yield* start;
        yield* offer;
        yield* download;
        yield* TestClock.adjust(24 * HOUR + 5 * MINUTE);
        yield* sleep(4 * MINUTE + 50_000);
        assert.equal(harness.quitAndInstalls(), 0);
        assertFreshCountdown(yield* minutesLeft);
      }),
    );
  });

  it.effect("after a new countdown when Fox was closed at the deadline", () => {
    const { harness, installed, offer, download, start, minutesLeft, run } = makeComputer({
      savedSchedule: JSON.stringify({
        version: "1.2.4",
        availableAt: 0,
        countdownAt: 24 * HOUR + 10 * MINUTE,
      }),
    });
    return run(
      Effect.gen(function* () {
        yield* TestClock.adjust(50 * HOUR);
        yield* start;
        yield* offer;
        yield* download;
        yield* TestClock.adjust("10 seconds");
        assert.equal(harness.quitAndInstalls(), 0);
        assertFreshCountdown(yield* minutesLeft);
        yield* TestClock.adjust(10 * MINUTE + 5_000);
        yield* Deferred.await(installed);
      }),
    );
  });

  it.effect("never during a recording", () => {
    const { computer, harness, installed, offer, download, start, minutesLeft, run } =
      makeComputer();
    return run(
      Effect.gen(function* () {
        yield* start;
        yield* offer;
        yield* download;
        computer.recording = true;
        yield* TestClock.adjust(30 * HOUR);
        assert.equal(harness.quitAndInstalls(), 0);
        computer.recording = false;
        yield* TestClock.adjust("10 seconds");
        assert.equal(harness.quitAndInstalls(), 0);
        assert.isAtMost((yield* minutesLeft)!, 1);
        yield* TestClock.adjust(MINUTE + 5_000);
        yield* Deferred.await(installed);
      }),
    );
  });

  it.effect("while away with a visible countdown that ends when the person is back", () => {
    const { computer, installed, offer, download, start, minutesLeft, run } = makeComputer();
    return run(
      Effect.gen(function* () {
        yield* start;
        yield* offer;
        yield* download;
        yield* TestClock.adjust(20 * MINUTE);
        computer.idleSeconds = 6 * 60;
        yield* TestClock.adjust("5 seconds");
        const left = yield* minutesLeft;
        assert.isDefined(left);
        assert.isAtMost(left!, 4);
        computer.idleSeconds = 0;
        yield* TestClock.adjust("5 seconds");
        assert.isUndefined(yield* minutesLeft);
        computer.idleSeconds = 10 * 60;
        yield* TestClock.adjust("5 seconds");
        yield* Deferred.await(installed);
      }),
    );
  });

  it.effect("not at once after a wake, though nobody touched the computer for hours", () => {
    const { computer, harness, installed, offer, download, start, sleep, run } = makeComputer();
    return run(
      Effect.gen(function* () {
        yield* start;
        yield* offer;
        yield* download;
        computer.idleSeconds = 8 * 3600;
        yield* sleep(8 * HOUR);
        assert.equal(harness.quitAndInstalls(), 0);
        yield* TestClock.adjust(10 * MINUTE + 5_000);
        yield* Deferred.await(installed);
      }),
    );
  });

  it.effect("only once the download is there, with the whole countdown after it", () => {
    const { computer, harness, offer, download, start, minutesLeft, run } = makeComputer();
    return run(
      Effect.gen(function* () {
        yield* start;
        yield* offer;
        yield* TestClock.adjust(26 * HOUR);
        assert.isUndefined(yield* minutesLeft);
        computer.working = true;
        yield* download;
        yield* TestClock.adjust("5 seconds");
        assert.equal(harness.quitAndInstalls(), 0);
        assertFreshCountdown(yield* minutesLeft);
      }),
    );
  });

  it.effect("without holding a quit when the downloaded file is gone", () => {
    const { harness, offer, start, run } = makeComputer();
    return run(
      Effect.gen(function* () {
        const updates = yield* start;
        yield* offer;
        harness.emit("update-downloaded", { version: "1.2.4", downloadedFile: "/cache/update" });
        yield* flushCallbacks;
        harness.deletedFiles.add("/cache/update");
        assert.isFalse(
          yield* updates.installOnQuit({ beforeStop: Effect.void, afterStop: Effect.void }),
        );
        assert.equal(harness.downloadCount(), 0);
        assert.equal(harness.quitAndInstalls(), 0);
      }),
    );
  });

  it.effect.each(["working", "recording"] as const)(
    "with the last five minutes shown when %s ended while nobody was there",
    (block) => {
      const { computer, harness, installed, offer, download, start, minutesLeft, run } =
        makeComputer();
      return run(
        Effect.gen(function* () {
          yield* start;
          yield* offer;
          yield* download;
          computer[block] = true;
          computer.idleSeconds = 3600;
          yield* TestClock.adjust(30 * MINUTE);
          assert.isUndefined(yield* minutesLeft);
          computer[block] = false;
          yield* TestClock.adjust("5 seconds");
          assert.equal(harness.quitAndInstalls(), 0);
          assert.isAbove((yield* minutesLeft)!, 4);
          yield* TestClock.adjust(5 * MINUTE);
          yield* Deferred.await(installed);
        }),
      );
    },
  );

  it.effect(
    "with the last five minutes shown when the download ended while nobody was there",
    () => {
      const { computer, harness, installed, offer, download, start, minutesLeft, run } =
        makeComputer();
      return run(
        Effect.gen(function* () {
          yield* start;
          yield* offer;
          computer.idleSeconds = 3600;
          yield* TestClock.adjust(30 * MINUTE);
          yield* download;
          yield* TestClock.adjust("5 seconds");
          assert.equal(harness.quitAndInstalls(), 0);
          assert.isAbove((yield* minutesLeft)!, 4);
          yield* TestClock.adjust(5 * MINUTE);
          yield* Deferred.await(installed);
        }),
      );
    },
  );

  // oxlint-disable effecttsgo/global-date -- An install window is in local hours.
  const hourAt = (time: number) => new Date(time).getHours();
  const minutesPastHour = new Date(0).getMinutes();
  // oxlint-enable effecttsgo/global-date
  const withWindow = (from: number, to: number) =>
    makeComputer({
      policy: {
        ...DesktopUpdatePolicy.unmanagedUpdatePolicy,
        installWindow: { startHour: hourAt(from), endHour: hourAt(to) },
      },
    });

  it.effect("with the last five minutes shown when a window opens while nobody is there", () => {
    const { computer, harness, installed, offer, download, start, minutesLeft, run } = withWindow(
      2 * HOUR,
      5 * HOUR,
    );
    return run(
      Effect.gen(function* () {
        yield* start;
        yield* offer;
        yield* download;
        computer.idleSeconds = 1800;
        yield* TestClock.adjust((120 - minutesPastHour) * MINUTE + 5_000);
        assert.equal(harness.quitAndInstalls(), 0);
        assert.isAbove((yield* minutesLeft)!, 4);
        yield* TestClock.adjust(5 * MINUTE);
        yield* Deferred.await(installed);
      }),
    );
  });

  it.effect("after a new countdown when the window closed during the first one", () => {
    const { harness, installed, offer, download, start, minutesLeft, run } = withWindow(
      22 * HOUR,
      25 * HOUR,
    );
    return run(
      Effect.gen(function* () {
        yield* TestClock.adjust((55 - minutesPastHour) * MINUTE);
        yield* start;
        yield* offer;
        yield* download;
        yield* TestClock.adjust(24 * HOUR + MINUTE);
        assert.isAbove((yield* minutesLeft)!, 8);
        yield* TestClock.adjust(5 * MINUTE);
        assert.isUndefined(yield* minutesLeft);
        yield* TestClock.adjust(20 * HOUR + 59 * MINUTE + 5_000);
        assert.equal(harness.quitAndInstalls(), 0);
        assertFreshCountdown(yield* minutesLeft);
        yield* TestClock.adjust(10 * MINUTE + 5_000);
        yield* Deferred.await(installed);
      }),
    );
  });
});
