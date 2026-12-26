import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ComputerControlError,
  type ComputerControlStatus,
  ComputerPermission,
  type ComputerPermissionId,
} from "@t3tools/contracts/computerControl";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerSettings from "../serverSettings.ts";
import * as ComputerHelper from "./ComputerHelper.ts";
import * as DesktopComputerChannel from "./DesktopComputerChannel.ts";

/** Long enough for a model to think between two calls. */
const IDLE = "60 seconds";
const INDICATOR_WAIT = "5 seconds";

export interface ComputerCaller {
  readonly threadId: ThreadId;
  readonly title: string;
  readonly latestUserMessageAt: DateTime.Utc | null;
}

const refuse = (code: string, message: string) => new ComputerControlError({ code, message });

const decodeStatus = Schema.decodeUnknownEffect(
  Schema.Struct({
    permissions: Schema.Array(ComputerPermission),
    systemVersion: Schema.optionalKey(Schema.String),
  }),
);

export class ComputerControl extends Context.Service<
  ComputerControl,
  {
    /** Whether the switch is on and this server can act on it. Permissions may still be missing. */
    readonly available: Effect.Effect<boolean>;
    readonly status: Effect.Effect<ComputerControlStatus, ComputerControlError>;
    /** Opens the system's own page or request. Only a person's click in Settings calls this. */
    readonly requestPermission: (
      permission: ComputerPermissionId,
    ) => Effect.Effect<ComputerControlStatus, ComputerControlError>;
    readonly run: (
      caller: ComputerCaller,
      method: "apps" | "look" | "act",
      params: unknown,
    ) => Effect.Effect<ComputerHelper.HelperResult, ComputerControlError>;
    /** Ends control now. No thread gets it back until its user writes again. */
    readonly stop: Effect.Effect<void>;
  }
>()("t3/computerControl/ComputerControl") {}

export const make = Effect.gen(function* () {
  const helper = yield* ComputerHelper.ComputerHelper;
  const desktop = yield* DesktopComputerChannel.DesktopComputerChannel;
  const settings = yield* ServerSettings.ServerSettingsService;
  const platform = yield* HostProcess.Platform;
  const scope = yield* Effect.scope;
  const turn = yield* Semaphore.make(1);

  let holder: { readonly caller: ComputerCaller; calls: number } | undefined;
  let stoppedAt: number | undefined;
  let idle: Fiber.Fiber<void> | undefined;

  const enabled = settings.getSettings.pipe(
    Effect.map((value) => value.enableComputerControl),
    Effect.orElseSucceed(() => false),
  );

  const release = Effect.suspend(() => {
    if (holder === undefined) return Effect.void;
    holder = undefined;
    return desktop
      .send({ type: "hideIndicator" })
      .pipe(Effect.andThen(helper.call("release")), Effect.ignore);
  });

  const stop = Effect.gen(function* () {
    stoppedAt = yield* Clock.currentTimeMillis;
    yield* helper.cancel;
    yield* release;
  });

  yield* Stream.fromPubSub(desktop.events).pipe(
    Stream.filter((event) => event.type === "stop"),
    Stream.merge(Stream.fromPubSub(helper.stopPresses)),
    Stream.runForEach(() => stop),
    Effect.forkScoped({ startImmediately: true }),
  );
  yield* Stream.unwrap(settings.subscribeChanges).pipe(
    Stream.filter((value) => !value.enableComputerControl),
    Stream.runForEach(() =>
      helper.cancel.pipe(Effect.andThen(release), Effect.andThen(helper.stop)),
    ),
    Effect.forkScoped({ startImmediately: true }),
  );
  yield* Effect.addFinalizer(() => desktop.send({ type: "hideIndicator" }));

  /** The agent acts only once the desktop app says its Stop button is on the screen. */
  const showIndicator = Effect.fnUntraced(function* (caller: ComputerCaller) {
    yield* Effect.scoped(
      Effect.gen(function* () {
        const events = yield* PubSub.subscribe(desktop.events);
        yield* desktop.send({ type: "showIndicator", title: caller.title });
        while ((yield* PubSub.take(events)).type !== "indicatorShown");
      }),
    ).pipe(
      Effect.timeoutOrElse({
        duration: INDICATOR_WAIT,
        orElse: () =>
          Effect.andThen(
            desktop.send({ type: "hideIndicator" }),
            Effect.fail(
              refuse(
                "no_indicator",
                "Fox could not show its Stop button, so it did not start computer control.",
              ),
            ),
          ),
      }),
    );
  });

  const allow = Effect.fnUntraced(function* (caller: ComputerCaller) {
    if (!(yield* enabled)) {
      return yield* refuse(
        "off",
        "Computer control is off. The user can turn it on in Settings, Computer control.",
      );
    }
    if (!desktop.available) {
      return yield* refuse(
        "no_desktop_app",
        "Computer control needs the Fox desktop app running on this computer.",
      );
    }
    if (holder !== undefined && holder.caller.threadId !== caller.threadId) {
      return yield* refuse(
        "busy",
        `The thread "${holder.caller.title}" is controlling the computer. Try again when it is done.`,
      );
    }
    const wroteAt =
      caller.latestUserMessageAt === null ? 0 : DateTime.toEpochMillis(caller.latestUserMessageAt);
    if (stoppedAt !== undefined && wroteAt <= stoppedAt) {
      return yield* refuse(
        "stopped",
        "The user stopped computer control. Do not try again until they write to you.",
      );
    }
  });

  const status = Effect.gen(function* () {
    const availability = !desktop.available
      ? ("no-desktop-app" as const)
      : (yield* helper.path) === undefined
        ? ("no-helper" as const)
        : ("ready" as const);
    const system =
      availability === "ready"
        ? yield* helper.call("status").pipe(
            Effect.flatMap(decodeStatus),
            Effect.catchTags({
              SchemaError: () =>
                Effect.fail(refuse("helper_failed", "The computer control helper sent bad data.")),
            }),
          )
        : { permissions: [] };
    return {
      availability,
      platform,
      ...system,
      controller:
        holder === undefined
          ? null
          : { threadId: holder.caller.threadId, title: holder.caller.title },
    } satisfies ComputerControlStatus;
  });

  return ComputerControl.of({
    status,
    available: Effect.gen(function* () {
      return desktop.available && (yield* enabled) && (yield* helper.path) !== undefined;
    }),
    stop,
    requestPermission: Effect.fn("ComputerControl.requestPermission")(function* (permission) {
      yield* helper.call("request_permission", { permission });
      yield* desktop.send({ type: "openPermission", permission });
      return yield* status;
    }),
    run: Effect.fn("ComputerControl.run")(function* (caller, method, params) {
      const session = yield* turn.withPermits(1)(
        Effect.gen(function* () {
          yield* allow(caller);
          if (holder === undefined) {
            yield* showIndicator(caller);
            // Stop or the switch may have come while the indicator was opening.
            yield* allow(caller).pipe(
              Effect.tapError(() => desktop.send({ type: "hideIndicator" })),
            );
            holder = { caller, calls: 0 };
          }
          holder.calls++;
          if (idle !== undefined) yield* Fiber.interrupt(idle);
          return holder;
        }),
      );
      return yield* helper.call(method, params).pipe(
        Effect.ensuring(
          Effect.gen(function* () {
            session.calls--;
            if (holder !== session || session.calls > 0) return;
            idle = yield* Effect.sleep(IDLE).pipe(Effect.andThen(release), Effect.forkIn(scope));
          }),
        ),
      );
    }),
  });
});

export const layer = Layer.effect(ComputerControl, make);
