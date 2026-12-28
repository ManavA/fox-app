import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

const LEASE_MS = 12 * 60 * 1000;

export const make = () => {
  let lease: { id: string; expiresAt: number } | undefined;
  let inFlight = 0;
  const release = (id: string) =>
    Effect.sync(() => {
      if (lease?.id === id) lease = undefined;
    });
  const reserved = (now: number) => lease !== undefined && lease.expiresAt > now;

  const prepare = <E, R>(id: string, idle: Effect.Effect<boolean, E, R>) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        if (reserved(now) || inFlight !== 0) return false;
        lease = { id, expiresAt: now + LEASE_MS };
        return yield* restore(idle).pipe(
          Effect.onExit((exit) => (Exit.isSuccess(exit) && exit.value ? Effect.void : release(id))),
        );
      }),
    );

  const admit = <A, E, R, B, F, S>(work: Effect.Effect<A, E, R>, refused: Effect.Effect<B, F, S>) =>
    Effect.uninterruptibleMask((restore): Effect.Effect<A | B, E | F, R | S> =>
      Effect.gen(function* () {
        if (reserved(yield* Clock.currentTimeMillis)) return yield* restore(refused);
        inFlight += 1;
        return yield* restore(work).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              inFlight -= 1;
            }),
          ),
        );
      }),
    );

  return { prepare, release, admit };
};

export class DesktopHandoff extends Context.Reference<ReturnType<typeof make> | undefined>(
  "t3/desktopHandoff",
  { defaultValue: () => undefined },
) {}
