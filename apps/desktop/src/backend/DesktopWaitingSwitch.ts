import type { DesktopHandoffGap } from "@t3tools/contracts/desktopBootstrap";
import type { DesktopWaitingSwitchState } from "@t3tools/contracts/ipc";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopBackendPool from "./DesktopBackendPool.ts";
import * as DesktopBackgroundService from "./DesktopBackgroundService.ts";
import { type IdleAttempt, type ServerWorkServices, withIdleServers } from "./DesktopServerWork.ts";

const CHECK_INTERVAL = Duration.seconds(30);

// How long an update has waited must survive closing the app, or its line would never show.
const WaitingRecord = Schema.fromJsonString(
  Schema.Struct({ key: Schema.String, since: Schema.String }),
);
const decodeRecord = Schema.decodeEffect(WaitingRecord);
const encodeRecord = Schema.encodeEffect(WaitingRecord);

export interface WaitInput {
  readonly target: DesktopWaitingSwitchState["target"];
  /** Names the version that waits, so a newer one starts its own clock. */
  readonly key: string;
  readonly first: Exclude<IdleAttempt, { readonly outcome: "switched" }>;
  readonly attempt: Effect.Effect<IdleAttempt>;
  readonly now: Effect.Effect<void>;
}

/** A restart of Fox or of its service that waits until nothing runs. */
export class DesktopWaitingSwitch extends Context.Service<
  DesktopWaitingSwitch,
  {
    readonly state: SubscriptionRef.SubscriptionRef<Option.Option<DesktopWaitingSwitchState>>;
    /**
     * Runs `operation`, which restarts this app's own servers, if nothing runs in them. With `gap`,
     * only turns count as running.
     */
    readonly whileIdle: <E, R>(
      operation: Effect.Effect<void, E, R>,
      gap?: DesktopHandoffGap,
    ) => Effect.Effect<IdleAttempt, E, R>;
    /** Returns after the switch. */
    readonly wait: (input: WaitInput) => Effect.Effect<void>;
    /** Stops waiting and switches, which ends running work. */
    readonly switchNow: Effect.Effect<void>;
  }
>()("@t3tools/desktop/backend/DesktopWaitingSwitch") {}

export const make = Effect.gen(function* () {
  const pool = yield* DesktopBackendPool.DesktopBackendPool;
  const service = yield* DesktopBackgroundService.DesktopBackgroundService;
  const fileSystem = yield* FileSystem.FileSystem;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const context = yield* Effect.context<ServerWorkServices>();
  const state = yield* SubscriptionRef.make(Option.none<DesktopWaitingSwitchState>());
  const nowRequest = yield* Ref.make(Option.none<Deferred.Deferred<void>>());
  const recordPath = environment.path.join(environment.stateDir, "waiting-switch.json");

  const whileIdle: DesktopWaitingSwitch["Service"]["whileIdle"] = Effect.fn(
    "desktop.waitingSwitch.whileIdle",
  )(function* <E, R>(operation: Effect.Effect<void, E, R>, gap?: DesktopHandoffGap) {
    const caller = yield* Effect.context<R>();
    const joined = yield* Ref.get(service.joined);
    const servers = yield* Effect.filter(yield* pool.list, (instance) =>
      // A joined service outlives this app. A server that is not ready has started no work.
      joined && instance.id === DesktopBackendPool.PRIMARY_INSTANCE_ID
        ? Effect.succeed(false)
        : instance.snapshot.pipe(Effect.map((snapshot) => snapshot.ready)),
    );
    return yield* withIdleServers(servers, operation.pipe(Effect.provideContext(caller)), gap).pipe(
      Effect.provideContext(context),
    );
  });

  const waitingSince = Effect.fn("desktop.waitingSwitch.waitingSince")(function* (key: string) {
    const saved = yield* fileSystem
      .readFileString(recordPath)
      .pipe(Effect.flatMap(decodeRecord), Effect.option);
    if (Option.isSome(saved) && saved.value.key === key) return saved.value.since;
    const since = DateTime.formatIso(yield* DateTime.now);
    yield* encodeRecord({ key, since }).pipe(
      Effect.flatMap((text) => fileSystem.writeFileString(recordPath, text)),
      Effect.ignore({ log: true }),
    );
    return since;
  });

  const wait: DesktopWaitingSwitch["Service"]["wait"] = Effect.fn("desktop.waitingSwitch.wait")(
    function* (input) {
      const requested = yield* Deferred.make<void>();
      const since = yield* waitingSince(input.key);
      yield* Ref.set(nowRequest, Option.some(requested));
      const show = (attempt: WaitInput["first"]) =>
        SubscriptionRef.set(
          state,
          Option.some({
            target: input.target,
            since,
            blockers: attempt.blockers,
            ...(attempt.outcome === "unsupported" ? { needsPerson: true } : {}),
          }),
        );
      yield* Effect.gen(function* () {
        let attempt: IdleAttempt = input.first;
        while (attempt.outcome !== "switched") {
          yield* show(attempt);
          // An older server cannot say when it is idle, so only the person can decide.
          const asked =
            attempt.outcome === "unsupported"
              ? yield* Deferred.await(requested).pipe(Effect.as(true))
              : Option.isSome(
                  yield* Deferred.await(requested).pipe(Effect.timeoutOption(CHECK_INTERVAL)),
                );
          if (asked) return yield* input.now;
          attempt = yield* input.attempt;
        }
      }).pipe(
        Effect.tap(() => fileSystem.remove(recordPath, { force: true }).pipe(Effect.ignore)),
        Effect.ensuring(
          Ref.get(nowRequest).pipe(
            Effect.flatMap((current) =>
              Option.contains(current, requested)
                ? Ref.set(nowRequest, Option.none()).pipe(
                    Effect.andThen(SubscriptionRef.set(state, Option.none())),
                  )
                : Effect.void,
            ),
          ),
        ),
      );
    },
  );

  const switchNow = Ref.get(nowRequest).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.void,
        onSome: (requested) => Deferred.succeed(requested, undefined).pipe(Effect.asVoid),
      }),
    ),
  );

  return DesktopWaitingSwitch.of({ state, whileIdle, wait, switchNow });
});

export const layer = Layer.effect(DesktopWaitingSwitch, make);
