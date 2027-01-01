import {
  type DesktopComputerEvent,
  SuperAgentError,
  type SuperAgentStatus,
} from "@t3tools/contracts/computerControl";
import {
  linkOriginIsFenced,
  type OrchestrationV2LinkOrigin,
} from "@t3tools/contracts/orchestrationV2";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { ServerConfig } from "../config.ts";
import * as DesktopComputerChannel from "../computerControl/DesktopComputerChannel.ts";
import * as ServerSettings from "../serverSettings.ts";

const READ_WAIT = "5 seconds";
/** Written by this server and by the native app. While it exists, no kept yes counts. */
const OFF_NOTE = "super-agent-off";

export interface SuperAgentModeShape {
  readonly active: Effect.Effect<boolean>;
  readonly status: Effect.Effect<SuperAgentStatus>;
  /** The current value, then each change. */
  readonly values: Stream.Stream<boolean>;
  /** Asks the person in the desktop app. Only that app's own client may call this. */
  readonly turnOn: Effect.Effect<SuperAgentStatus, SuperAgentError>;
  readonly turnOff: Effect.Effect<SuperAgentStatus>;
}

/**
 * Whether the person gave every agent full access without questions. It lies over the saved modes
 * and settings and changes none of them. Only the desktop app turns it on: no setting,
 * tool or request does. On macOS that app has the system check who is there. Elsewhere an agent's
 * own program could still click its question. Off wherever nothing provides it.
 */
export const SuperAgentMode = Context.Reference<SuperAgentModeShape>(
  "t3/superAgent/SuperAgentMode",
  {
    defaultValue: () => {
      const status = Effect.succeed<SuperAgentStatus>({
        availability: "no-desktop-app",
        on: false,
      });
      return {
        active: Effect.succeed(false),
        status,
        values: Stream.succeed(false),
        turnOn: status,
        turnOff: status,
      };
    },
  },
);

interface Linked {
  readonly linkOrigin?: OrchestrationV2LinkOrigin | undefined;
}

/** Work from a link below full access keeps the access the person approved for that link. */
export const covers = ({ linkOrigin }: Linked) =>
  linkOrigin === undefined || !linkOriginIsFenced(linkOrigin);

/** `thread` with the mode it runs in now, whatever mode it is saved with. */
export const effective = Effect.fnUntraced(function* <
  T extends Linked & { readonly runtimeMode: RuntimeMode },
>(mode: SuperAgentModeShape, thread: T) {
  return thread.runtimeMode !== "full-access" && covers(thread) && (yield* mode.active)
    ? { ...thread, runtimeMode: "full-access" as const }
    : thread;
});

/** The settings while the mode is on: it brings computer control without the switch for it. */
export const withComputerControl = <T extends { readonly enableComputerControl: boolean }>(
  settings: T,
  active: boolean,
): T => (active ? { ...settings, enableComputerControl: true } : settings);

export const make = Effect.gen(function* () {
  const desktop = yield* DesktopComputerChannel.DesktopComputerChannel;
  const { managedPolicy } = yield* ServerSettings.ServerSettingsService;
  const maxRuntimeMode = managedPolicy?.limits?.maxRuntimeMode;
  const managed = maxRuntimeMode !== undefined && maxRuntimeMode !== "full-access";
  // The desktop app can close while its server works on.
  const availabilityNow = () =>
    !desktop.available
      ? ("no-desktop-app" as const)
      : managed
        ? ("managed" as const)
        : ("ready" as const);
  const state = yield* SubscriptionRef.make(false);
  const known = yield* Deferred.make<void>();
  let untilQuit = false;
  const fileSystem = yield* FileSystem.FileSystem;
  const offNote = `${(yield* ServerConfig).stateDir}/${OFF_NOTE}`;
  let turnedOff = yield* fileSystem.exists(offNote).pipe(Effect.orElseSucceed(() => false));
  /** A turn off takes the question back, and a yes to it that comes later. */
  let withdrawn = false;

  const accept = Effect.fnUntraced(function* (event: DesktopComputerEvent) {
    if (event.type !== "superAgent") return;
    if (event.on && (event.asked ? withdrawn : turnedOff)) {
      yield* desktop.send({ type: "forgetSuperAgent" });
      return;
    }
    if (event.on && event.asked) {
      turnedOff = false;
      yield* fileSystem
        .remove(offNote, { force: true })
        .pipe(
          Effect.catch((error) =>
            Effect.logWarning("Super agent mode will be off after a restart", error),
          ),
        );
    }
    untilQuit = event.untilQuit === true;
    yield* SubscriptionRef.set(state, event.on);
  });

  if (availabilityNow() === "ready") {
    const events = yield* PubSub.subscribe(desktop.events);
    yield* Effect.gen(function* () {
      while (true) {
        const event: DesktopComputerEvent = yield* PubSub.take(events);
        if (event.type === "stop" && untilQuit && !desktop.available) {
          yield* SubscriptionRef.set(state, false);
        }
        if (event.type !== "superAgent") continue;
        yield* accept(event);
        yield* Deferred.succeed(known, undefined);
      }
    }).pipe(Effect.forkScoped({ startImmediately: true }));
    if (turnedOff) {
      yield* desktop.send({ type: "forgetSuperAgent" });
      yield* Deferred.succeed(known, undefined);
    } else {
      yield* desktop.send({ type: "checkSuperAgent", ask: false });
    }
    yield* Effect.sleep(READ_WAIT).pipe(
      Effect.andThen(Deferred.succeed(known, undefined)),
      Effect.forkScoped,
    );
  } else {
    yield* Deferred.succeed(known, undefined);
  }

  const active = Effect.andThen(Deferred.await(known), SubscriptionRef.get(state));
  const status = Effect.map(active, (on): SuperAgentStatus => ({
    availability: availabilityNow(),
    on,
    ...(untilQuit ? { untilQuit } : {}),
  }));

  return {
    active,
    status,
    values: Stream.unwrap(
      Effect.as(Deferred.await(known), Stream.changes(SubscriptionRef.changes(state))),
    ),
    turnOn: Effect.gen(function* () {
      if (managed && desktop.available) {
        return yield* new SuperAgentError({
          message: `${managedPolicy?.organization ?? "Your organization"} does not allow Full access, so Super agent mode is not available.`,
        });
      }
      if (availabilityNow() === "ready" && !(yield* active)) {
        yield* Effect.scoped(
          Effect.gen(function* () {
            const events = yield* PubSub.subscribe(desktop.events);
            withdrawn = false;
            yield* desktop.send({ type: "checkSuperAgent", ask: true });
            while (true) {
              const event = yield* PubSub.take(events);
              if (event.type === "stop" && !desktop.available) return;
              if (event.type !== "superAgent" || !event.asked) continue;
              return yield* accept(event);
            }
          }),
        );
      }
      return yield* status;
    }),
    turnOff: Effect.gen(function* () {
      withdrawn = true;
      yield* SubscriptionRef.set(state, false);
      turnedOff = true;
      yield* fileSystem
        .writeFileString(offNote, "")
        .pipe(
          Effect.catch((error) =>
            Effect.logWarning("Super agent mode may be on again after a restart", error),
          ),
        );
      if (availabilityNow() === "ready") yield* desktop.send({ type: "forgetSuperAgent" });
      return yield* status;
    }),
  } satisfies SuperAgentModeShape;
});

export const layer = Layer.effect(SuperAgentMode, make);
