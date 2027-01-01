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
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as HostProcess from "@t3tools/shared/HostProcess";

import { type BotChatsShape, modeOf } from "../bots/BotChats.ts";
import { ServerConfig } from "../config.ts";
import * as DesktopComputerChannel from "../computerControl/DesktopComputerChannel.ts";
import * as ServerSettings from "../serverSettings.ts";

const READ_WAIT = "5 seconds";
/** Written by this server and by the desktop app. While it exists, no kept yes counts. */
const OFF_NOTE = "super-agent-off";
/** What the desktop apps keep. */
const KEPT_YES = ["super-agent-approval.bin", "native-super-agent-approval.bin"];

const SECRETS = ["super-agent", "super-agent-native"];

/**
 * Without its secret a copy of a kept yes is worth nothing. Only the helper of the installed app,
 * so that a checkout never touches the yes of the real one.
 */
export const forgetSecrets = Effect.gen(function* () {
  const { computerControlPath } = yield* ServerConfig;
  if (computerControlPath === undefined || (yield* HostProcess.Platform) !== "darwin") return;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  for (const name of SECRETS) {
    yield* spawner
      .exitCode(
        ChildProcess.make(computerControlPath, ["--approval", "remove", name], {
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
        }),
      )
      .pipe(
        Effect.timeout("5 seconds"),
        Effect.catch((error) =>
          Effect.logWarning("Could not end the secret of Super agent mode", error),
        ),
      );
  }
});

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

/** A Bot asks like before: the person gives it Full access on its own page alone. */
export const lifts = (bots: BotChatsShape, thread: Linked & Parameters<BotChatsShape["of"]>[0]) =>
  covers(thread) ? Effect.map(bots.of(thread), (bot) => bot === null) : Effect.succeed(false);

/** `thread` with the mode it runs in now, whatever mode it is saved with. */
export const effective = Effect.fnUntraced(function* <
  T extends Linked & Parameters<BotChatsShape["of"]>[0] & { readonly runtimeMode: RuntimeMode },
>(mode: SuperAgentModeShape, bots: BotChatsShape, thread: T) {
  const bot = yield* bots.of(thread);
  if (bot !== null) return { ...thread, runtimeMode: modeOf(bot, thread.runtimeMode) };
  return thread.runtimeMode !== "full-access" && covers(thread) && (yield* mode.active)
    ? { ...thread, runtimeMode: "full-access" as const }
    : thread;
});

/** The settings while the mode is on: it brings computer control without the switch for it. */
export const withComputerControl = <T extends { readonly enableComputerControl: boolean }>(
  settings: T,
  active: boolean,
): T => (active ? { ...settings, enableComputerControl: true } : settings);

export const makeWith = Effect.fnUntraced(function* (forgetting: Effect.Effect<void>) {
  const desktop = yield* DesktopComputerChannel.DesktopComputerChannel;
  const { managedPolicy } = yield* ServerSettings.ServerSettingsService;
  const maxRuntimeMode = managedPolicy?.limits?.maxRuntimeMode;
  const managed = maxRuntimeMode !== undefined && maxRuntimeMode !== "full-access";
  const availability = !desktop.available
    ? ("no-desktop-app" as const)
    : managed
      ? ("managed" as const)
      : ("ready" as const);
  const state = yield* SubscriptionRef.make(false);
  const known = yield* Deferred.make<void>();
  let untilQuit = false;
  const fileSystem = yield* FileSystem.FileSystem;
  const { stateDir } = yield* ServerConfig;
  const offNote = `${stateDir}/${OFF_NOTE}`;
  let turnedOff = yield* fileSystem.exists(offNote).pipe(Effect.orElseSucceed(() => false));
  /** Counts the turn offs. A yes counts only for the question that came after the last one. */
  let turn = 0;
  const saving = yield* Semaphore.make(1);
  let answered = yield* Deferred.make<void>();
  const wakeAskers = Effect.gen(function* () {
    const before = answered;
    answered = yield* Deferred.make<void>();
    yield* Deferred.succeed(before, undefined);
  });

  const end = Effect.gen(function* () {
    turn += 1;
    turnedOff = true;
    yield* SubscriptionRef.set(state, false);
    yield* wakeAskers;
    yield* fileSystem.writeFileString(offNote, "").pipe(
      Effect.catch((error) =>
        Effect.logWarning("Super agent mode may be on again after a restart", error),
      ),
      Effect.andThen(
        Effect.forEach(KEPT_YES, (name) =>
          fileSystem.remove(`${stateDir}/${name}`, { force: true }).pipe(Effect.ignore),
        ),
      ),
      Effect.andThen(forgetting),
      saving.withPermit,
    );
  });

  const accept = Effect.fnUntraced(function* (event: DesktopComputerEvent) {
    if (event.type !== "superAgent") return;
    if (event.off) return yield* end;
    if (event.asked && event.turn !== turn) return;
    if (event.on && !event.asked && turnedOff) {
      yield* desktop.send({ type: "forgetSuperAgent" });
      return;
    }
    const now = turn;
    if (event.on && event.asked) {
      yield* fileSystem.remove(offNote, { force: true }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Super agent mode will be off after a restart", error),
        ),
        saving.withPermit,
      );
      if (now !== turn) return;
      turnedOff = false;
    }
    untilQuit = event.untilQuit === true;
    yield* SubscriptionRef.update(state, () => event.on && now === turn);
    if (event.asked) yield* wakeAskers;
  });

  if (availability === "ready") {
    const events = yield* PubSub.subscribe(desktop.events);
    yield* Effect.gen(function* () {
      while (true) {
        const event: DesktopComputerEvent = yield* PubSub.take(events);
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
    availability,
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
      if (availability === "managed") {
        return yield* new SuperAgentError({
          message: `${managedPolicy?.organization ?? "Your organization"} does not allow Full access, so Super agent mode is not available.`,
        });
      }
      if (availability === "ready" && !(yield* active)) {
        const answer = answered;
        yield* desktop.send({ type: "checkSuperAgent", ask: true, turn });
        yield* Deferred.await(answer);
      }
      return yield* status;
    }),
    turnOff: Effect.gen(function* () {
      yield* end;
      if (availability === "ready") yield* desktop.send({ type: "forgetSuperAgent" });
      return yield* status;
    }),
  } satisfies SuperAgentModeShape;
});

export const layer = Layer.effect(
  SuperAgentMode,
  Effect.gen(function* () {
    const services = yield* Effect.context<
      ServerConfig | ChildProcessSpawner.ChildProcessSpawner
    >();
    return yield* makeWith(Effect.provide(forgetSecrets, services));
  }),
);
