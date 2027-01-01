import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  COMPUTER_SETUP_LINK,
  ComputerControlError,
  ComputerControlTestResult,
  type ComputerControlStatus,
  ComputerPermission,
  type ComputerPermissionHelp,
  type ComputerPermissionId,
} from "@t3tools/contracts/computerControl";
import { ProviderDriverKind, type ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerSettingsService from "../serverSettings.ts";
import * as SuperAgentMode from "../superAgent/SuperAgentMode.ts";
import * as ComputerHelper from "./ComputerHelper.ts";
import * as DesktopComputerChannel from "./DesktopComputerChannel.ts";

/** Long enough for a model to think between two calls of a running turn. */
const IDLE = "60 seconds";
const INDICATOR_WAIT = "5 seconds";
const APPROVAL_WAIT = "5 seconds";

export interface ComputerCaller {
  readonly threadId: ThreadId;
  readonly title: string;
  readonly instanceId: ProviderInstanceId;
  /** The agent's own computer control is still loaded in this chat. */
  readonly ownControlLoaded?: boolean | "unknown";
  /** Super agent mode counts in this chat. It never does for a Bot. */
  readonly superAgent?: boolean;
  /** Written by the user: a wake or another agent's message must not undo Stop. */
  readonly latestUserAuthoredMessageAt: DateTime.Utc | null;
}

/** Whether Fox offers its computer control to this agent, which may use its own instead. */
export const isOfferedTo = (
  settings: Pick<
    ServerSettings,
    "enableComputerControl" | "ownComputerControl" | "providerInstances"
  >,
  instanceId: ProviderInstanceId,
) =>
  settings.enableComputerControl &&
  !settings.ownComputerControl.includes(
    settings.providerInstances[instanceId]?.driver ?? ProviderDriverKind.make(instanceId),
  );

const Target = Schema.Struct({ app: Schema.String });
const decodeTarget = Schema.decodeUnknownOption(
  Schema.Struct({ window: Schema.optionalKey(Target), front: Schema.optionalKey(Target) }),
);

const refuse = (code: string, message: string) => new ComputerControlError({ code, message });

const SETUP = `Put this link in your answer, it opens the setup: [Set up computer control](${COMPUTER_SETUP_LINK})`;

const SystemStatus = Schema.Struct({
  permissions: Schema.Array(ComputerPermission),
  systemVersion: Schema.optionalKey(Schema.String),
  /** The user allowed something that this helper process cannot use yet. */
  stale: Schema.optionalKey(Schema.Boolean),
});
const decodeTest = Schema.decodeUnknownEffect(ComputerControlTestResult);
const decodeStatus = Schema.decodeUnknownEffect(SystemStatus);

const ownControl = refuse(
  "own_control",
  "The user chose your program's own computer control instead of Fox's in Settings. Use that one.",
);

const stopped = refuse(
  "stopped",
  "The user stopped computer control. Do not try again until they write to you.",
);

export class ComputerControl extends Context.Service<
  ComputerControl,
  {
    /** Whether an agent can use it now: it is on, and the system grants what it needs. */
    readonly available: Effect.Effect<boolean>;
    /** Whether it could be turned on here: the desktop app runs, with a helper for this system. */
    readonly supported: Effect.Effect<boolean>;
    readonly status: Effect.Effect<ComputerControlStatus, ComputerControlError>;
    /** Only a person in Settings calls this. */
    readonly requestPermission: (
      permission: ComputerPermissionId,
      help: ComputerPermissionHelp,
    ) => Effect.Effect<ComputerControlStatus, ComputerControlError>;
    readonly run: (
      caller: ComputerCaller,
      method: "apps" | "look" | "act" | "map",
      params: unknown,
    ) => Effect.Effect<ComputerHelper.HelperResult, ComputerControlError>;
    /** Keeps every agent from the computer until the scope closes. */
    readonly occupy: (reason: string) => Effect.Effect<void, ComputerControlError, Scope.Scope>;
    /** Turns the setting on once the person says yes in the desktop app. */
    readonly turnOn: Effect.Effect<ComputerControlStatus, ComputerControlError>;
    /** Reads the title of Fox's own test window and nothing else. Only the person's setup calls it. */
    readonly test: Effect.Effect<typeof ComputerControlTestResult.Type, ComputerControlError>;
    /** Frees the computer if the run that ended at `at` was the last to use it. */
    readonly turnEnded: (threadId: ThreadId, at: DateTime.Utc) => Effect.Effect<void>;
    /** Ends control now. No thread gets it back until its user writes again. */
    readonly stop: Effect.Effect<void>;
  }
>()("t3/computerControl/ComputerControl") {}

export const make = Effect.gen(function* () {
  const helper = yield* ComputerHelper.ComputerHelper;
  const desktop = yield* DesktopComputerChannel.DesktopComputerChannel;
  const settings = yield* ServerSettingsService.ServerSettingsService;
  const superAgent = yield* SuperAgentMode.SuperAgentMode;
  const platform = yield* HostProcess.Platform;
  const scope = yield* Effect.scope;
  const turn = yield* Semaphore.make(1);

  let holder:
    | {
        readonly caller: ComputerCaller;
        calls: number;
        calledAt: number;
        ended: boolean;
        app?: string;
        /** The user gave control to the agent's own while this ran. */
        handedOver?: boolean;
      }
    | undefined;
  let stoppedAt: number | undefined;
  let stops = 0;
  let occupied: string | undefined;
  let offeredPermission = false;
  let approved: boolean | undefined;
  let untilQuit = false;
  let system: Omit<typeof SystemStatus.Type, "stale"> | undefined;
  let idle: Fiber.Fiber<void> | undefined;

  const askDesktop = (ask: boolean) =>
    Effect.scoped(
      Effect.gen(function* () {
        const events = yield* PubSub.subscribe(desktop.events);
        yield* desktop.send({ type: "checkApproval", ask });
        while (true) {
          const event = yield* PubSub.take(events);
          if (event.type !== "approval" || event.asked !== ask) continue;
          untilQuit = event.untilQuit === true;
          return event.approved;
        }
      }),
    );

  const isApproved = Effect.gen(function* () {
    if (!desktop.available) return false;
    if (approved === undefined) {
      const answer = yield* askDesktop(false).pipe(Effect.timeoutOption(APPROVAL_WAIT));
      if (Option.isNone(answer)) return false;
      approved ??= answer.value;
    }
    return approved;
  });

  const forgetApproval = Effect.suspend(() => {
    if (approved === false) return Effect.void;
    approved = false;
    return desktop.send({ type: "forgetApproval" });
  });

  const switchedOn = settings.getSettings.pipe(
    Effect.map((value) => value.enableComputerControl),
    Effect.orElseSucceed(() => false),
  );

  // Any agent can write the settings file, so its value counts only with the person's approval.
  const allowedBySwitch = Effect.gen(function* () {
    return (yield* switchedOn) && (yield* isApproved);
  });
  const enabled = Effect.gen(function* () {
    return (yield* superAgent.active) || (yield* allowedBySwitch);
  });
  const isLifted = (caller: ComputerCaller) =>
    caller.superAgent === true ? superAgent.active : Effect.succeed(false);

  const release = Effect.suspend(() => {
    if (holder === undefined) return Effect.void;
    holder = undefined;
    return desktop
      .send({ type: "hideIndicator" })
      .pipe(Effect.andThen(helper.call("release")), Effect.ignore);
  });

  const stop = Effect.gen(function* () {
    stops++;
    stoppedAt = yield* Clock.currentTimeMillis;
    yield* helper.cancel;
    yield* release;
  });

  const turnOff = Effect.gen(function* () {
    stops++;
    yield* helper.cancel;
    yield* release;
    yield* helper.stop;
  });

  yield* Stream.fromPubSub(desktop.events).pipe(
    Stream.filter((event) => event.type === "stop"),
    Stream.merge(Stream.fromPubSub(helper.stopPresses)),
    Stream.runForEach(() => stop),
    Effect.forkScoped({ startImmediately: true }),
  );
  yield* Stream.fromPubSub(helper.pauses).pipe(
    Stream.runForEach((paused) => desktop.send({ type: "setPaused", paused })),
    Effect.forkScoped({ startImmediately: true }),
  );
  yield* Stream.unwrap(settings.subscribeChanges).pipe(
    Stream.filter((value) => !value.enableComputerControl),
    Stream.runForEach(() =>
      Effect.gen(function* () {
        yield* forgetApproval;
        if (!(yield* superAgent.active)) yield* turnOff;
      }),
    ),
    Effect.forkScoped({ startImmediately: true }),
  );
  // What was allowed without limits must not go on with them lifted.
  yield* superAgent.values.pipe(
    Stream.drop(1),
    Stream.filter((on) => !on),
    Stream.runForEach(() => turnOff),
    Effect.forkScoped({ startImmediately: true }),
  );
  yield* Stream.unwrap(settings.subscribeChanges).pipe(
    Stream.filter(
      (value) =>
        holder !== undefined &&
        !isOfferedTo({ ...value, enableComputerControl: true }, holder.caller.instanceId),
    ),
    Stream.runForEach(() =>
      Effect.suspend(() => {
        if (holder === undefined) return Effect.void;
        holder.handedOver = true;
        stops++;
        return Effect.andThen(helper.cancel, release);
      }),
    ),
    Effect.forkScoped({ startImmediately: true }),
  );
  // It may have been turned off while Fox was closed.
  if (!(yield* switchedOn)) yield* forgetApproval;
  yield* Effect.addFinalizer(() => desktop.send({ type: "hideIndicator" }));

  /** The agent acts only once the desktop app says its Stop button is on the screen. */
  const showIndicator = Effect.fnUntraced(function* (caller: ComputerCaller) {
    yield* Effect.scoped(
      Effect.gen(function* () {
        const events = yield* PubSub.subscribe(desktop.events);
        yield* desktop.send({
          type: "showIndicator",
          title: caller.title,
          ...((yield* isLifted(caller)) ? { superAgent: true } : {}),
        });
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
    const lifted = yield* isLifted(caller);
    if (!lifted && !(yield* desktop.available ? allowedBySwitch : switchedOn)) {
      return yield* refuse(
        "off",
        `Computer control is off. The user can turn it on in the Fox desktop app. ${SETUP}`,
      );
    }
    const offered = yield* settings.getSettings.pipe(
      Effect.map((value) =>
        isOfferedTo(SuperAgentMode.withComputerControl(value, lifted), caller.instanceId),
      ),
      Effect.orElseSucceed(() => false),
    );
    if (!offered) return yield* ownControl;
    if (caller.ownControlLoaded === "unknown") {
      return yield* refuse(
        "own_control",
        "Fox could not find out from your program whether its own computer control is on, and only one may act. Fox asks again with the user's next message.",
      );
    }
    if (caller.ownControlLoaded === true) {
      return yield* refuse(
        "own_control",
        "Your program's own computer control is still on in this chat, and only one may act. Fox's takes over with the user's next message after your background commands have ended.",
      );
    }
    if (!desktop.available) {
      return yield* refuse(
        "no_desktop_app",
        "Computer control needs the Fox desktop app running on this computer.",
      );
    }
    if (occupied !== undefined) return yield* refuse("busy", `${occupied} Try again later.`);
    if (holder !== undefined && holder.caller.threadId !== caller.threadId) {
      return yield* refuse(
        "busy",
        `The thread "${holder.caller.title}" is controlling the computer. Try again when it is done.`,
      );
    }
    const wroteAt =
      caller.latestUserAuthoredMessageAt === null
        ? 0
        : DateTime.toEpochMillis(caller.latestUserAuthoredMessageAt);
    if (stoppedAt !== undefined && wroteAt <= stoppedAt) return yield* stopped;
  });

  /** The helper answers one call at a time, so a running batch does not hold this up. */
  const readSystem = Effect.gen(function* () {
    if (system !== undefined && holder !== undefined && holder.calls > 0) return system;
    const { stale, ...read } = yield* helper.call("status").pipe(
      Effect.flatMap(decodeStatus),
      Effect.catchTags({
        SchemaError: () =>
          Effect.fail(refuse("helper_failed", "The computer control helper sent bad data.")),
      }),
    );
    system = read;
    if (stale && holder === undefined) yield* helper.stop;
    return system;
  });

  const status = Effect.gen(function* () {
    const availability = !desktop.available
      ? ("no-desktop-app" as const)
      : (yield* helper.path) === undefined
        ? ("no-helper" as const)
        : ("ready" as const);
    const allowed = yield* isApproved;
    return {
      availability,
      approved: allowed || (yield* superAgent.active),
      ...(allowed && untilQuit ? { untilQuit } : {}),
      platform,
      ...(availability === "ready" ? yield* readSystem : { permissions: [] }),
      controller:
        holder === undefined
          ? null
          : {
              threadId: holder.caller.threadId,
              title: holder.caller.title,
              ...(holder.app === undefined ? {} : { app: holder.app }),
            },
    } satisfies ComputerControlStatus;
  });

  const test = Effect.gen(function* () {
    if (!(yield* enabled)) return yield* refuse("off", "Computer control is off.");
    return yield* helper.call("test_title").pipe(
      Effect.flatMap(decodeTest),
      Effect.catchTags({
        SchemaError: () =>
          Effect.fail(refuse("helper_failed", "The computer control helper sent bad data.")),
      }),
      // A new window takes a moment to reach the system's list.
      Effect.repeat({
        until: ({ title }) => title !== null,
        times: 10,
        schedule: Schedule.spaced("200 millis"),
      }),
    );
  });

  return ComputerControl.of({
    status,
    test,
    supported: Effect.map(helper.path, (path) => desktop.available && path !== undefined),
    available: Effect.gen(function* () {
      if (!(yield* enabled) || (yield* helper.path) === undefined) return false;
      const { permissions } = yield* readSystem;
      return permissions.length > 0 && permissions.every(({ granted }) => granted);
    }).pipe(Effect.orElseSucceed(() => false)),
    turnOn: Effect.gen(function* () {
      if (!desktop.available) return yield* status;
      if (yield* askDesktop(true)) {
        yield* settings
          .updateSettings({ enableComputerControl: true })
          .pipe(
            Effect.mapError((cause) =>
              refuse("settings", `Could not save the setting: ${cause.message}`),
            ),
          );
        approved = true;
      }
      return yield* status;
    }),
    stop,
    occupy: Effect.fn("ComputerControl.occupy")(function* (reason) {
      yield* turn.withPermits(1)(
        Effect.suspend(() => {
          if (occupied !== undefined) return Effect.fail(refuse("busy", occupied));
          if (holder !== undefined)
            return Effect.fail(
              refuse(
                "busy",
                `"${holder.caller.title}" is controlling the computer. Stop it first.`,
              ),
            );
          occupied = reason;
          return Effect.void;
        }),
      );
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          occupied = undefined;
        }),
      );
    }),
    turnEnded: Effect.fn("ComputerControl.turnEnded")(function* (threadId, at) {
      if (holder?.caller.threadId !== threadId) return;
      if (DateTime.toEpochMillis(at) < holder.calledAt) return;
      if (holder.calls > 0) holder.ended = true;
      else yield* release;
    }),
    requestPermission: Effect.fn("ComputerControl.requestPermission")(function* (permission, help) {
      if (help === "ask") yield* helper.call("request_permission", { permission });
      yield* desktop.send({ type: "helpWithPermission", permission, help });
      return yield* status;
    }),
    run: Effect.fn("ComputerControl.run")(function* (caller, method, params) {
      const before = stops;
      const session = yield* turn.withPermits(1)(
        Effect.gen(function* () {
          yield* allow(caller);
          if (holder === undefined) {
            yield* showIndicator(caller);
            // Stop or the switch may have come while the indicator was opening.
            yield* allow(caller).pipe(
              Effect.tapError(() => desktop.send({ type: "hideIndicator" })),
            );
            holder = { caller, calls: 0, calledAt: 0, ended: false };
          }
          holder.calls++;
          holder.calledAt = yield* Clock.currentTimeMillis;
          holder.ended = false;
          if (idle !== undefined) yield* Fiber.interrupt(idle);
          return holder;
        }),
      );
      return yield* isLifted(caller).pipe(
        Effect.flatMap((noLimits) =>
          stops === before ? helper.call(method, params, { noLimits }) : Effect.fail(stopped),
        ),
        Effect.tap((result) => {
          const target = Option.getOrUndefined(decodeTarget(result));
          const app = (target?.window ?? target?.front)?.app;
          if (app === undefined || holder !== session || session.app === app) return Effect.void;
          session.app = app;
          return desktop.send({ type: "nameApp", app });
        }),
        Effect.tapError(({ missing }) => {
          const permission = missing?.[0];
          // Once: the person may have closed the card on purpose, and an agent tries again.
          if (permission === undefined || session.handedOver || offeredPermission) {
            return Effect.void;
          }
          offeredPermission = true;
          return desktop.send({ type: "helpWithPermission", permission, help: "settings" });
        }),
        Effect.mapError((error) =>
          session.handedOver
            ? ownControl
            : error.missing === undefined
              ? error
              : new ComputerControlError({
                  code: error.code,
                  message: `${error.message} ${SETUP}`,
                  missing: error.missing,
                }),
        ),
        Effect.ensuring(
          Effect.gen(function* () {
            session.calls--;
            if (holder !== session || session.calls > 0) return;
            if (session.ended) return yield* release;
            idle = yield* Effect.sleep(IDLE).pipe(Effect.andThen(release), Effect.forkIn(scope));
          }),
        ),
      );
    }),
  });
});

export const layer = Layer.effect(ComputerControl, make);
