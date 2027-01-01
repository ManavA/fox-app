import { ComputerControlError } from "@t3tools/contracts/computerControl";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as ComputerControl from "./ComputerControl.ts";
import * as ComputerHelper from "./ComputerHelper.ts";
import * as DesktopComputerChannel from "./DesktopComputerChannel.ts";

const SIGN_WAIT = "5 seconds";

export interface RecordingListener {
  readonly item: (item: unknown) => Effect.Effect<unknown>;
  readonly paused: (paused: boolean) => Effect.Effect<unknown>;
  /** Once, also when the helper went away or the person pressed Stop in the menu bar. */
  readonly ended: Effect.Effect<unknown>;
}

/**
 * Watches what a person does on this computer. Another system needs only another helper that
 * answers `record_start`, `record_pause`, `record_resume` and `record_stop`.
 */
export class TaskRecorder extends Context.Service<
  TaskRecorder,
  {
    readonly available: Effect.Effect<boolean>;
    readonly start: (listener: RecordingListener) => Effect.Effect<void, ComputerControlError>;
    readonly pause: (paused: boolean) => Effect.Effect<void, ComputerControlError>;
    /** Returns after the listener has heard everything. */
    readonly stop: Effect.Effect<void>;
  }
>()("t3/computerControl/TaskRecorder") {}

const RECORDS: ReadonlySet<string> = new Set(["darwin"]);
const END = Symbol("end");

const make = Effect.gen(function* () {
  const helper = yield* ComputerHelper.ComputerHelper;
  const desktop = yield* DesktopComputerChannel.DesktopComputerChannel;
  const control = yield* ComputerControl.ComputerControl;
  const platform = yield* HostProcess.Platform;
  const owner = yield* Effect.scope;

  let current:
    | {
        readonly listener: RecordingListener;
        readonly done: Deferred.Deferred<void>;
        readonly end: Effect.Effect<unknown>;
      }
    | undefined;

  const hear = (items: unknown, listener: RecordingListener) =>
    Array.isArray(items) ? Effect.forEach(items, listener.item, { discard: true }) : Effect.void;

  const stop = Effect.suspend(() => {
    const own = current;
    if (own === undefined) return Effect.void;
    return own.end.pipe(Effect.andThen(Deferred.await(own.done)));
  });

  const pause = Effect.fn("TaskRecorder.pause")(function* (paused: boolean) {
    const own = current;
    if (own === undefined) return;
    const { items } = yield* helper.call(paused ? "record_pause" : "record_resume");
    yield* hear(items, own.listener);
    yield* desktop.send({ type: "setRecording", paused });
    yield* own.listener.paused(paused);
  });

  const start = Effect.fn("TaskRecorder.start")(function* (listener: RecordingListener) {
    if (!desktop.available)
      return yield* new ComputerControlError({
        code: "no_desktop_app",
        message: "Open the Fox app on this computer to teach a task.",
      });
    const scope = yield* Scope.fork(owner);
    const done = yield* Deferred.make<void>();
    const queue = yield* PubSub.unbounded<unknown>();
    const begin = Effect.gen(function* () {
      // No agent may act meanwhile: its clicks would look like the person's.
      yield* control.occupy("Someone is showing Fox a task.");
      const heard = yield* PubSub.subscribe(queue);
      const events = yield* PubSub.subscribe(desktop.events);
      const recorded = yield* PubSub.subscribe(helper.recorded);
      yield* Effect.addFinalizer(() => desktop.send({ type: "hideRecording" }));
      yield* desktop.send({ type: "showRecording" });
      yield* Effect.gen(function* () {
        while ((yield* PubSub.take(events)).type !== "recordingShown");
      }).pipe(
        Effect.timeoutOrElse({
          duration: SIGN_WAIT,
          orElse: () =>
            Effect.fail(
              new ComputerControlError({
                code: "no_indicator",
                message: "Fox could not show that it records, so it did not start.",
              }),
            ),
        }),
      );
      yield* helper.call("record_start").pipe(
        Effect.tapError(({ missing }) =>
          missing?.[0] === undefined
            ? Effect.void
            : desktop.send({
                type: "helpWithPermission",
                permission: missing[0],
                help: "settings",
              }),
        ),
      );
      yield* Stream.fromSubscription(recorded).pipe(
        Stream.runForEach((item) =>
          PubSub.publish(queue, item === ComputerHelper.LOST ? END : item),
        ),
        Effect.forkIn(scope, { startImmediately: true }),
      );
      const end = Effect.suspend(() => {
        if (current?.done !== done) return Effect.void;
        return helper.call("record_stop").pipe(
          // What the helper said before its answer is on its way through the same queue.
          Effect.flatMap(({ items }) =>
            Array.isArray(items) ? PubSub.publishAll(helper.recorded, items) : Effect.void,
          ),
          Effect.ignore,
          Effect.andThen(PubSub.publish(helper.recorded, ComputerHelper.LOST)),
        );
      });
      current = { listener, done, end };
      yield* Stream.fromSubscription(events).pipe(
        Stream.runForEach((event) => {
          if (event.type === "stop") return end;
          if (event.type !== "recording") return Effect.void;
          return event.action === "stop" ? end : Effect.ignore(pause(event.action === "pause"));
        }),
        Effect.forkIn(scope, { startImmediately: true }),
      );
      yield* Effect.gen(function* () {
        while (true) {
          const item = yield* PubSub.take(heard);
          if (item === END) break;
          yield* listener.item(item);
        }
        current = undefined;
        yield* listener.ended;
        yield* Deferred.succeed(done, undefined);
      }).pipe(
        Effect.ensuring(Scope.close(scope, Exit.void)),
        Effect.forkIn(owner, { startImmediately: true }),
      );
    });
    yield* begin.pipe(
      Scope.provide(scope),
      Effect.onError(() => Scope.close(scope, Exit.void)),
    );
  });

  return TaskRecorder.of({
    available: Effect.map(control.supported, (supported) => supported && RECORDS.has(platform)),
    start,
    pause,
    stop,
  });
});

export const layer = Layer.effect(TaskRecorder, make);
