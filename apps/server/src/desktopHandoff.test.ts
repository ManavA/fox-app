import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import * as Handoff from "./desktopHandoff.ts";

it.effect("closes admission before checking idle and reopens after an aborted handoff", () =>
  Effect.gen(function* () {
    const gate = Handoff.make();
    const checking = yield* Deferred.make<void>();
    const idle = yield* Deferred.make<boolean>();
    const refused = Effect.succeed("retry");
    const run = gate.admit(Effect.succeed("accepted"), refused);
    const prepare = yield* gate
      .prepare(
        "attempt",
        Deferred.succeed(checking, undefined).pipe(Effect.andThen(Deferred.await(idle))),
      )
      .pipe(Effect.forkScoped);
    yield* Deferred.await(checking);
    expect(yield* run).toBe("retry");
    yield* Deferred.succeed(idle, false);
    expect(yield* Fiber.join(prepare)).toBe(false);
    expect(yield* run).toBe("accepted");
    expect(yield* gate.prepare("attempt", Effect.succeed(true))).toBe(true);
    expect(yield* run).toBe("retry");
    yield* gate.release("another attempt");
    expect(yield* run).toBe("retry");
    yield* gate.release("attempt");
    expect(yield* run).toBe("accepted");
  }),
);

it.effect("an admitted operation prevents the handoff from reserving an idle server", () =>
  Effect.gen(function* () {
    const gate = Handoff.make();
    const started = yield* Deferred.make<void>();
    const completed = yield* Deferred.make<void>();
    const work = yield* gate
      .admit(
        Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(completed))),
        Effect.die("work should enter before handoff"),
      )
      .pipe(Effect.forkScoped);
    yield* Deferred.await(started);
    expect(yield* gate.prepare("attempt", Effect.succeed(true))).toBe(false);
    yield* Deferred.succeed(completed, undefined);
    yield* Fiber.join(work);
    expect(yield* gate.prepare("attempt", Effect.succeed(true))).toBe(true);
  }),
);

it.effect("holds turns while the update asks, through the install, and lets go when it stops", () =>
  Effect.gen(function* () {
    const gate = Handoff.make();
    let begun = 0;
    yield* gate.watchHolds(
      Effect.sync(() => {
        begun += 1;
      }),
    );
    expect(yield* gate.holding).toBe(false);
    yield* gate.hold;
    yield* TestClock.adjust("50 seconds");
    yield* gate.hold;
    yield* TestClock.adjust("50 seconds");
    expect(yield* gate.holding).toBe(true);
    expect(begun).toBe(1);

    expect(yield* gate.prepare("install", Effect.succeed(true))).toBe(true);
    yield* TestClock.adjust("5 minutes");
    expect(yield* gate.holding).toBe(true);
    yield* gate.release("install");
    expect(yield* gate.holding).toBe(false);

    yield* gate.hold;
    expect(begun).toBe(2);
    yield* TestClock.adjust("61 seconds");
    expect(yield* gate.holding).toBe(false);
  }),
);
