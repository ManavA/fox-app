import { ComputerControlError } from "@t3tools/contracts/computerControl";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../config.ts";

const PROTOCOL = 1;

const HelperLine = Schema.fromJsonString(
  Schema.Struct({
    event: Schema.optionalKey(Schema.String),
    protocol: Schema.optionalKey(Schema.Int),
    /** What a person did while they show a task. */
    item: Schema.optionalKey(Schema.Unknown),
    id: Schema.optionalKey(Schema.Int),
    /** Where the call spent its time. For the trace, not for the agent. */
    timing: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
    ok: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
    error: Schema.optionalKey(
      Schema.Struct({
        code: Schema.String,
        message: Schema.String,
        missing: Schema.optionalKey(
          Schema.Array(Schema.Literals(["accessibility", "screen_recording", "input"])),
        ),
      }),
    ),
  }),
);
const decodeLine = Schema.decodeUnknownEffect(HelperLine);
const encodeRequest = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

/** Comes through `recorded` when the helper went away. */
export const LOST = Symbol("lost");

export type HelperResult = Readonly<Record<string, unknown>>;

const helperFailed = (message: string) =>
  new ComputerControlError({ code: "helper_failed", message });

export class ComputerHelper extends Context.Service<
  ComputerHelper,
  {
    /** Undefined when this build has no helper for this system. */
    readonly path: Effect.Effect<string | undefined>;
    /** Interrupting the call stops only that call. */
    readonly call: (
      method: string,
      params?: unknown,
      options?: { readonly noLimits: boolean },
    ) => Effect.Effect<HelperResult, ComputerControlError>;
    /** Stops every call made so far, also one that still waits for the helper to start. */
    readonly cancel: Effect.Effect<void>;
    /** The user pressed the stop shortcut, where the helper owns it. */
    readonly stopPresses: PubSub.PubSub<void>;
    /** Whether a call waits because the user moves the pointer. */
    readonly pauses: PubSub.PubSub<boolean>;
    /** What a person does while they show a task. */
    readonly recorded: PubSub.PubSub<unknown>;
    readonly stop: Effect.Effect<void>;
  }
>()("t3/computerControl/ComputerHelper") {}

interface Waiting {
  readonly answer: Deferred.Deferred<HelperResult, ComputerControlError>;
  timing?: Readonly<Record<string, unknown>>;
}

interface Running {
  readonly scope: Scope.Closeable;
  readonly send: (message: unknown) => void;
  readonly pending: Map<number, Waiting>;
}

/** Runs one helper process, started by the first call and restarted after a crash. */
export const makeWith = Effect.fn("ComputerHelper.makeWith")(function* (command: {
  readonly path: Effect.Effect<string | undefined>;
  readonly args: ReadonlyArray<string>;
}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const owner = yield* Effect.scope;
  const starting = yield* Semaphore.make(1);
  const stopPresses = yield* PubSub.unbounded<void>();
  const pauses = yield* PubSub.unbounded<boolean>();
  const recorded = yield* PubSub.unbounded<unknown>();
  let running: Running | undefined;
  let nextId = 0;
  let cancels = 0;

  const start = Effect.gen(function* () {
    const path = yield* command.path;
    if (path === undefined) {
      return yield* new ComputerControlError({
        code: "no_helper",
        message: "This build of Fox cannot control this computer.",
      });
    }
    const scope = yield* Scope.fork(owner);
    const input = yield* Queue.unbounded<string>();
    const ready = yield* Deferred.make<void, ComputerControlError>();
    const pending: Running["pending"] = new Map();
    const child = yield* spawner
      .spawn(
        ChildProcess.make(path, [...command.args], {
          stdin: Stream.encodeText(Stream.fromQueue(input)),
          stdout: "pipe",
          stderr: "inherit",
        }),
      )
      .pipe(
        Scope.provide(scope),
        Effect.mapError((cause) =>
          helperFailed(`Could not start computer control: ${cause.message}`),
        ),
      );
    const current: Running = {
      scope,
      send: (message) => Queue.offerUnsafe(input, `${encodeRequest(message)}\n`),
      pending,
    };
    const ended = Effect.gen(function* () {
      if (running === current) running = undefined;
      yield* PubSub.publish(recorded, LOST);
      const failure = helperFailed(
        "The computer control helper stopped. Try again; it starts by itself.",
      );
      yield* Deferred.fail(ready, failure);
      for (const { answer } of pending.values()) yield* Deferred.fail(answer, failure);
      pending.clear();
      yield* Scope.close(scope, Exit.void);
    });
    yield* child.stdout.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.runForEach((line) =>
        Effect.gen(function* () {
          const message = yield* decodeLine(line).pipe(Effect.option);
          if (Option.isNone(message)) return;
          const { event, protocol, item, id, ok, error, timing } = message.value;
          if (event === "ready") {
            yield* protocol === PROTOCOL
              ? Deferred.succeed(ready, undefined)
              : Deferred.fail(
                  ready,
                  helperFailed("The computer control helper is from another version of Fox."),
                );
          }
          if (event === "recorded") yield* PubSub.publish(recorded, item);
          if (event === "stop") yield* PubSub.publish(stopPresses, undefined);
          if (event === "paused" || event === "resumed") {
            yield* PubSub.publish(pauses, event === "paused");
          }
          const waiting = id === undefined ? undefined : pending.get(id);
          if (id === undefined || waiting === undefined) return;
          pending.delete(id);
          if (timing !== undefined) waiting.timing = timing;
          yield* error === undefined
            ? Deferred.succeed(waiting.answer, ok ?? {})
            : Deferred.fail(waiting.answer, new ComputerControlError(error));
        }),
      ),
      Effect.ignore,
      Effect.andThen(ended),
      Effect.forkIn(owner),
    );
    yield* Deferred.await(ready).pipe(
      Effect.timeoutOrElse({
        duration: "10 seconds",
        orElse: () => Effect.fail(helperFailed("The computer control helper did not start.")),
      }),
      Effect.onError(() => Scope.close(scope, Exit.void)),
    );
    running = current;
    return current;
  });

  const cancel = Effect.sync(() => {
    cancels++;
    running?.send({ id: 0, method: "cancel" });
  });

  return ComputerHelper.of({
    path: command.path,
    cancel,
    stopPresses,
    pauses,
    recorded,
    stop: Effect.suspend(() => {
      const current = running;
      running = undefined;
      return current === undefined ? Effect.void : Scope.close(current.scope, Exit.void);
    }),
    call: Effect.fn("ComputerHelper.call")(function* (method, params, options) {
      const before = cancels;
      const current = yield* starting.withPermits(1)(
        Effect.suspend(() => (running === undefined ? start : Effect.succeed(running))),
      );
      const answer = yield* Deferred.make<HelperResult, ComputerControlError>();
      if (cancels !== before) {
        return yield* new ComputerControlError({
          code: "stopped",
          message: "The user stopped computer control. Do not try again until they write to you.",
        });
      }
      const id = ++nextId;
      const waiting: Waiting = { answer };
      current.pending.set(id, waiting);
      current.send({
        id,
        method,
        params: params ?? {},
        ...(options?.noLimits === true ? { no_limits: true } : {}),
      });
      return yield* Deferred.await(answer).pipe(
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            if (current.pending.delete(id)) {
              current.send({ id: 0, method: "cancel", params: { id } });
            }
          }),
        ),
        Effect.ensuring(
          Effect.suspend(() =>
            Effect.annotateCurrentSpan({
              "computer.method": method,
              ...(waiting.timing === undefined
                ? {}
                : { "computer.timing": encodeRequest(waiting.timing) }),
            }),
          ),
        ),
      );
    }),
  });
});

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const name = "t3-computer-control";
  const candidates =
    platform !== "darwin" && platform !== "linux"
      ? []
      : [
          config.computerControlPath,
          ...["release", "debug"].map((profile) =>
            path.resolve(
              import.meta.dirname,
              "../../../../native/computer-control/target",
              profile,
              name,
            ),
          ),
        ].filter((candidate) => candidate !== undefined);
  return yield* makeWith({
    path: Effect.gen(function* () {
      for (const candidate of candidates) {
        if (yield* fileSystem.exists(candidate).pipe(Effect.orElseSucceed(() => false)))
          return candidate;
      }
      return undefined;
    }),
    // The desktop app owns every Fox window and is this server's parent.
    args: [process.pid, process.ppid].flatMap((pid) => ["--own-pid", String(pid)]),
  });
});

export const layer = Layer.effect(ComputerHelper, make);
