import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as SuperAgentMode from "./SuperAgentMode.ts";

/** The mode as a switch the test flips, without a desktop app. */
export const controllable = (initial: boolean) => {
  const state = Effect.runSync(SubscriptionRef.make(initial));
  const observed = Deferred.makeUnsafe<void>();
  const status = Effect.map(SubscriptionRef.get(state), (on) => ({
    availability: "ready" as const,
    on,
  }));
  const set = (on: boolean) => Effect.andThen(SubscriptionRef.set(state, on), status);
  return {
    set,
    /** Waits until something follows the mode's changes. */
    observed: Deferred.await(observed),
    layer: Layer.succeed(SuperAgentMode.SuperAgentMode, {
      active: SubscriptionRef.get(state),
      status,
      values: SubscriptionRef.changes(state).pipe(
        Stream.tap(() => Deferred.succeed(observed, undefined)),
      ),
      turnOn: set(true),
      turnOff: set(false),
    }),
  };
};
