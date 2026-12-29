import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import type { RunningWork } from "@t3tools/contracts/desktopBootstrap";
import type { ServerWaitingUpdate } from "@t3tools/contracts/server";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as DesktopHandoff from "../desktopHandoff.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as RunningWorkList from "./RunningWork.ts";

const CHECK_INTERVAL = Duration.seconds(10);
const LIST_TIMEOUT = Duration.seconds(5);

/** The blockers as a short English list, for logs, command output and older clients. */
export const describeRunningWork = (blockers: ReadonlyArray<RunningWork>) => {
  const named = blockers.filter(({ title }) => title !== "").map(({ title }) => `"${title}"`);
  if (named.length === 0) return "work Fox cannot name";
  const more = blockers.length - 3;
  return `${named.slice(0, 3).join(", ")}${named.length > 3 ? ` and ${more} more` : ""}`;
};

export class RunningWorkError extends Schema.TaggedError<RunningWorkError>()("RunningWorkError", {
  description: Schema.String,
}) {
  override get message(): string {
    return `Restarting now would stop ${this.description}. Update again when that work ends.`;
  }
}

export interface SwitchRequest<E> {
  readonly targetVersion: string;
  readonly when: "idle" | "now" | undefined;
  /** Runs once nothing works, before new work is held back. */
  readonly beforeReserve?: Effect.Effect<void, E>;
  /** Returns the launcher's id for the update, if it has one. */
  readonly switchOver: Effect.Effect<string | void, E>;
}

/** Restarts the server only while nothing runs in it, unless the person asks for it now. */
export class IdleSwitch extends Context.Service<
  IdleSwitch,
  {
    readonly waiting: SubscriptionRef.SubscriptionRef<ServerWaitingUpdate | null>;
    readonly blockers: Effect.Effect<ReadonlyArray<RunningWork>>;
    /** A waiting request outlives its caller, and a later request replaces it. */
    readonly request: <E extends { readonly message: string }>(
      input: SwitchRequest<E>,
    ) => Effect.Effect<"switched" | "waiting", E | RunningWorkError>;
    /** Runs the request that waits for this version now. None if nothing waits for it. */
    readonly hurry: (
      targetVersion: string,
    ) => Effect.Effect<Option.Option<string | void>, { readonly message: string }>;
  }
>()("t3/background/IdleSwitch") {}

export const make = Effect.fn("IdleSwitch.make")(function* (
  list: Effect.Effect<ReadonlyArray<RunningWork>>,
) {
  const scope = yield* Effect.scope;
  const random = yield* SecureRandom.SecureRandom;
  const gate = (yield* DesktopHandoff.DesktopHandoff) ?? DesktopHandoff.make();
  const waiting = yield* SubscriptionRef.make<ServerWaitingUpdate | null>(null);
  const waiter = yield* Ref.make<
    | {
        readonly fiber: Fiber.Fiber<void>;
        readonly targetVersion: string;
        readonly run: Effect.Effect<string | void, { readonly message: string }>;
      }
    | undefined
  >(undefined);
  const lock = yield* Semaphore.make(1);
  const blockers = list.pipe(
    Effect.timeout(LIST_TIMEOUT),
    Effect.orElseSucceed(() => RunningWorkList.UNKNOWN_WORK),
  );

  // The lease stays after a successful switch: the server stops next, so no work may start.
  const whileIdle = Effect.fn("IdleSwitch.whileIdle")(function* <E>(
    switchOver: Effect.Effect<string | void, E>,
  ) {
    const id = yield* random.uuidV4().pipe(Effect.orDie);
    const idle = blockers.pipe(Effect.map((work) => work.length === 0));
    if (!(yield* gate.prepare(id, idle))) return false;
    yield* switchOver.pipe(Effect.onError(() => gate.release(id)));
    return true;
  });

  const cancelWaiting = Effect.gen(function* () {
    const current = yield* Ref.getAndSet(waiter, undefined);
    if (current !== undefined) yield* Fiber.interrupt(current.fiber);
    yield* SubscriptionRef.set(waiting, null);
  });

  const waitForIdle = Effect.fn("IdleSwitch.waitForIdle")(function* <
    E extends { readonly message: string },
  >(input: SwitchRequest<E>, first: ReadonlyArray<RunningWork>) {
    const since = DateTime.formatIso(yield* DateTime.now);
    let shown: ServerWaitingUpdate = {
      targetVersion: input.targetVersion,
      since,
      blockers: first,
    };
    yield* SubscriptionRef.set(waiting, shown);
    const show = (next: Partial<ServerWaitingUpdate>) => {
      const updated = { ...shown, ...next };
      if (JSON.stringify(updated) === JSON.stringify(shown)) return Effect.void;
      shown = updated;
      return SubscriptionRef.set(waiting, updated);
    };
    const attempt = Effect.gen(function* () {
      const work = yield* blockers;
      yield* show({ blockers: work });
      if (work.length > 0) return false;
      yield* input.beforeReserve ?? Effect.void;
      return yield* whileIdle(input.switchOver);
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("The waiting update could not switch.", { reason: error.message }).pipe(
          Effect.andThen(show({ problem: error.message.trim() || "The switch failed." })),
          Effect.as(false),
        ),
      ),
    );
    yield* Effect.sleep(CHECK_INTERVAL).pipe(
      Effect.andThen(attempt),
      Effect.repeat({ until: (switched) => switched }),
    );
  });

  const request: IdleSwitch["Service"]["request"] = (input) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        if (input.when === "now") {
          yield* cancelWaiting;
          yield* input.beforeReserve ?? Effect.void;
          yield* input.switchOver;
          return "switched" as const;
        }
        const work = yield* blockers;
        if (work.length === 0) {
          yield* input.beforeReserve ?? Effect.void;
          if (yield* whileIdle(input.switchOver)) {
            yield* cancelWaiting;
            return "switched" as const;
          }
        }
        const found = work.length === 0 ? yield* blockers : work;
        if (input.when === undefined) {
          return yield* new RunningWorkError({ description: describeRunningWork(found) });
        }
        yield* cancelWaiting;
        const fiber = yield* waitForIdle(input, found).pipe(Effect.forkIn(scope));
        yield* Ref.set(waiter, {
          fiber,
          targetVersion: input.targetVersion,
          run: Effect.andThen(input.beforeReserve ?? Effect.void, input.switchOver),
        });
        return "waiting" as const;
      }),
    );

  const hurry: IdleSwitch["Service"]["hurry"] = (targetVersion) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* Ref.get(waiter);
        if (current?.targetVersion !== targetVersion) return Option.none();
        yield* cancelWaiting;
        return Option.some(yield* current.run);
      }),
    );

  return IdleSwitch.of({ waiting, blockers, request, hurry });
});

export const layer = Layer.effect(
  IdleSwitch,
  Effect.gen(function* () {
    const context = yield* Effect.context<TerminalManager.TerminalManager | SqlClient.SqlClient>();
    return yield* make(RunningWorkList.list.pipe(Effect.provideContext(context)));
  }),
);

/** A server where nothing runs, for tests and benchmarks. */
export const layerIdle = Layer.effect(IdleSwitch, make(Effect.succeed([]))).pipe(
  Layer.provide(NodeCrypto.layerSecureRandom),
);
