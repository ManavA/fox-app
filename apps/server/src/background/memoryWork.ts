import type { RunningWork } from "@t3tools/contracts/desktopBootstrap";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

type Read = Effect.Effect<ReadonlyArray<RunningWork>>;

/** Work that is only in memory, so that the database cannot name it. A restart loses it. */
export class MemoryWork extends Context.Reference<Set<Read>>("t3/background/memoryWork", {
  defaultValue: () => new Set(),
}) {}

export const listMemoryWork = Effect.gen(function* () {
  return (yield* Effect.all([...(yield* MemoryWork)])).flat();
});

export const addMemoryWork = Effect.fn("addMemoryWork")(function* (read: Read) {
  const readers = yield* MemoryWork;
  yield* Effect.acquireRelease(
    Effect.sync(() => readers.add(read)),
    () => Effect.sync(() => readers.delete(read)),
  );
});
