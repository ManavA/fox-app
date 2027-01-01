// oxlint-disable effecttsgo/global-timers-in-effect -- a fiber per tick is the cost this avoids
import * as Effect from "effect/Effect";

/**
 * Runs a small synchronous reading at an interval until the scope closes. A fiber that wakes each
 * second costs about ten times more than the reading itself, all day long.
 */
export const everyWithoutRuntime = (milliseconds: number, read: () => void) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const timer = setInterval(read, milliseconds);
      timer.unref();
      return timer;
    }),
    (timer) => Effect.sync(() => clearInterval(timer)),
  );
