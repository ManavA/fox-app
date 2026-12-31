import type { RunningWork } from "@t3tools/contracts/desktopBootstrap";
import { type UpdateHolder, updateHolderTitle } from "@t3tools/shared/updateHolders";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

export interface HeldWork {
  readonly holder: UpdateHolder;
  readonly subject?: string | undefined;
  readonly since: number;
}
type Read = () => ReadonlyArray<HeldWork>;

/** Work that hangs must not hold back updates for ever. */
export const HOLDS_AT_MOST_MS = 24 * 60 * 60_000;

/** Work that is only in memory, so that the database cannot name it. A restart loses it. */
export class MemoryWork extends Context.Reference<Set<Read>>("t3/background/memoryWork", {
  defaultValue: () => new Set(),
}) {}

export const listMemoryWork = Effect.gen(function* () {
  const now = yield* Clock.currentTimeMillis;
  const oldest = new Map<string, HeldWork>();
  for (const work of [...(yield* MemoryWork)].flatMap((read) => read())) {
    const key = `${work.holder}\0${work.subject ?? ""}`;
    const known = oldest.get(key);
    if (now - work.since >= HOLDS_AT_MOST_MS || (known && known.since <= work.since)) continue;
    oldest.set(key, work);
  }
  return [...oldest.values()].map(({ holder, subject, since }): RunningWork => ({
    kind: "agent",
    title: updateHolderTitle(holder, subject),
    since: DateTime.formatIso(DateTime.makeUnsafe(since)),
    holder,
    ...(subject === undefined ? {} : { subject }),
  }));
});

export const addMemoryWork = Effect.fn("addMemoryWork")(function* (read: Read) {
  const readers = yield* MemoryWork;
  yield* Effect.acquireRelease(
    Effect.sync(() => readers.add(read)),
    () => Effect.sync(() => readers.delete(read)),
  );
});

/** An update of Fox waits while the effect runs. */
export const holdsUpdate =
  (holder: UpdateHolder, subject?: string | undefined) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.gen(function* () {
      const readers = yield* MemoryWork;
      const work = [{ holder, subject, since: yield* Clock.currentTimeMillis }];
      const read = () => work;
      return yield* Effect.acquireUseRelease(
        Effect.sync(() => readers.add(read)),
        () => effect,
        () => Effect.sync(() => readers.delete(read)),
      );
    });
