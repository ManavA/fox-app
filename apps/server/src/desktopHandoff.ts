import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

const LEASE_MS = 12 * 60 * 1000;
// The desktop asks again every few seconds while it waits, so a crashed one does not hold turns.
const HOLD_MS = 60 * 1000;
// A turn can wait for a held chat in a way that Fox cannot see, so a hold has to end by itself.
const HOLD_LIMIT_MS = 2 * 60 * 60 * 1000;
const HOLD_REST_MS = 5 * 60 * 1000;

export const make = () => {
  let lease: { id: string; expiresAt: number } | undefined;
  let inFlight = 0;
  let holdUntil = 0;
  let holdSince = 0;
  let restUntil = 0;
  const needed = new Set<string>();
  const needing = new Map<string, number>();
  let onHold: Effect.Effect<void> = Effect.void;
  const release = (id: string) =>
    Effect.sync(() => {
      if (lease?.id === id) lease = undefined;
    });
  const reserved = (now: number) => lease !== undefined && lease.expiresAt > now;

  /** Whether new turns wait in their queues for an update. */
  const holding = Effect.map(
    Clock.currentTimeMillis,
    (now) => holdUntil > now || (holdUntil > 0 && reserved(now)),
  );
  const hold = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    if (now < restUntil) return;
    const already = yield* holding;
    if (!already) {
      holdSince = now;
      needed.clear();
    } else if (now - holdSince >= HOLD_LIMIT_MS) {
      restUntil = now + HOLD_REST_MS;
      holdUntil = 0;
      return;
    }
    holdUntil = now + HOLD_MS;
    if (!already) yield* onHold;
  });
  /** An agent works with this chat and can wait for its answer, so the hold lets it run. */
  const needs = (threadId: string) =>
    Effect.sync(() => {
      needed.add(threadId);
    });
  const needsWhile = <A, E, R>(threadId: string, wait: Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        needing.set(threadId, (needing.get(threadId) ?? 0) + 1);
      }),
      () => wait,
      () =>
        Effect.sync(() => {
          const left = (needing.get(threadId) ?? 1) - 1;
          if (left === 0) needing.delete(threadId);
          else needing.set(threadId, left);
        }),
    );
  const isNeeded = (threadId: string) => needed.has(threadId) || needing.has(threadId);
  /** `react` runs each time a hold begins, to wait for its end. */
  const watchHolds = (react: Effect.Effect<void>) =>
    Effect.sync(() => {
      onHold = react;
    });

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

  return {
    prepare,
    release,
    admit,
    hold,
    holding,
    watchHolds,
    needs,
    needsWhile,
    isNeeded,
  };
};

export class DesktopHandoff extends Context.Reference<ReturnType<typeof make> | undefined>(
  "t3/desktopHandoff",
  { defaultValue: () => undefined },
) {}
