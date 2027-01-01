import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as BackgroundPolicy from "./BackgroundPolicy.ts";

const REST_MINUTES = 5;

const pauseWhileUnused = Effect.fnUntraced(function* (
  policy: BackgroundPolicy.BackgroundPolicy["Service"],
) {
  for (let minute = 0; minute < REST_MINUTES; minute++) {
    yield* Effect.sleep("1 minute");
    const { leases } = yield* policy.snapshot;
    if (leases.some((lease) => lease.recentlyInteracted)) return;
  }
});

/**
 * The wait between two sweeps: a minute while somebody uses Fox, five while nobody does. It ends
 * within a minute after somebody returns. Only for sweeps that catch what no event reports.
 */
export const makeSweepPause = Effect.map(
  Effect.serviceOption(BackgroundPolicy.BackgroundPolicy),
  Option.match({ onNone: () => Effect.sleep("1 minute"), onSome: pauseWhileUnused }),
);
