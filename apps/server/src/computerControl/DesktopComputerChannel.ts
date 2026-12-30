import * as NodeNet from "node:net";

import { DesktopComputerCommand, DesktopComputerEvent } from "@t3tools/contracts/computerControl";
import * as NodeStream from "@effect/platform-node/NodeStream";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import { writeAllToFileDescriptor } from "../resourceTelemetry/DesktopTelemetryReceiver.ts";

const decodeEvent = Schema.decodeUnknownEffect(Schema.fromJsonString(DesktopComputerEvent));
const encodeCommand = Schema.encodeEffect(Schema.fromJsonString(DesktopComputerCommand));

/** The desktop app's side of computer control: the indicator, Stop, and system permission pages. */
export class DesktopComputerChannel extends Context.Service<
  DesktopComputerChannel,
  {
    /** False on a server the desktop app did not start. */
    readonly available: boolean;
    readonly events: PubSub.PubSub<DesktopComputerEvent>;
    readonly send: (command: DesktopComputerCommand) => Effect.Effect<void>;
  }
>()("t3/computerControl/DesktopComputerChannel") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const events = yield* PubSub.unbounded<DesktopComputerEvent>();
  const inputFd = config.desktopComputerFd;
  const controlFd = config.desktopComputerControlFd;
  if (inputFd === undefined || controlFd === undefined) {
    return DesktopComputerChannel.of({
      available: false,
      events,
      send: Effect.fn("DesktopComputerChannel.send")(() => Effect.void),
    });
  }
  const readable = yield* Effect.acquireRelease(
    Effect.sync(() => new NodeNet.Socket({ fd: inputFd, readable: true, writable: false })),
    (stream) => Effect.sync(() => stream.destroy()),
  );
  let attached = true;
  yield* NodeStream.fromReadable<Uint8Array, Error>({
    evaluate: () => readable,
    closeOnDone: true,
    onError: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
  }).pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runForEach((line) =>
      decodeEvent(line).pipe(
        Effect.option,
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.void,
            onSome: (event) => PubSub.publish(events, event),
          }),
        ),
      ),
    ),
    Effect.catchCause((cause) => Effect.logWarning("desktop computer channel stopped", { cause })),
    Effect.ensuring(
      Effect.sync(() => {
        attached = false;
      }).pipe(Effect.andThen(PubSub.publish(events, { type: "stop" }))),
    ),
    Effect.forkScoped,
  );
  const lock = yield* Semaphore.make(1);
  return DesktopComputerChannel.of({
    get available() {
      return attached;
    },
    events,
    send: Effect.fn("DesktopComputerChannel.send")(function* (command) {
      if (!attached) return;
      yield* encodeCommand(command).pipe(
        Effect.flatMap((line) => writeAllToFileDescriptor(controlFd, Buffer.from(`${line}\n`))),
        Effect.catchCause((cause) =>
          Effect.logWarning("desktop computer command failed", { cause }),
        ),
        lock.withPermits(1),
      );
    }),
  });
});

export const layer = Layer.effect(DesktopComputerChannel, make);
