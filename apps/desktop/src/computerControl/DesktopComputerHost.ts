import {
  type ComputerPermissionId,
  DesktopComputerCommand,
  DesktopComputerEvent,
} from "@t3tools/contracts/computerControl";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
const decodeCommand = Schema.decodeUnknownOption(Schema.fromJsonString(DesktopComputerCommand));
const encodeEvent = Schema.encodeSync(Schema.fromJsonString(DesktopComputerEvent));

/** The desktop side of computer control. The server lets no agent act before `indicatorShown`. */
export class DesktopComputerHost extends Context.Service<
  DesktopComputerHost,
  {
    readonly events: Stream.Stream<Uint8Array>;
    readonly handleCommandLine: (line: string) => Effect.Effect<void>;
  }
>()("@t3tools/desktop/computerControl/DesktopComputerHost") {}

export const makeWith = Effect.fn("desktop.computerHost.makeWith")(function* <E>(ports: {
  readonly show: (title: string, onStop: () => void) => Effect.Effect<void, E>;
  readonly hide: () => void;
  readonly openPermission: (permission: ComputerPermissionId) => Effect.Effect<unknown>;
}) {
  const outbox = yield* PubSub.unbounded<DesktopComputerEvent>();
  const lineEncoder = new TextEncoder();
  const hide = Effect.sync(ports.hide);
  yield* Effect.addFinalizer(() => hide);

  return DesktopComputerHost.of({
    events: Stream.fromPubSub(outbox).pipe(
      Stream.map((event) => lineEncoder.encode(`${encodeEvent(event)}\n`)),
      Stream.ensuring(hide),
    ),
    handleCommandLine: Effect.fn("desktop.computerHost.handleCommandLine")(function* (line) {
      const command = decodeCommand(line);
      if (Option.isNone(command)) return;
      if (command.value.type === "hideIndicator") return yield* hide;
      if (command.value.type === "openPermission") {
        yield* ports.openPermission(command.value.permission);
        return;
      }
      const { title } = command.value;
      const stop = () => {
        ports.hide();
        PubSub.publishUnsafe<DesktopComputerEvent>(outbox, { type: "stop" });
      };
      yield* ports.show(title, stop).pipe(
        Effect.andThen(PubSub.publish<DesktopComputerEvent>(outbox, { type: "indicatorShown" })),
        Effect.catch((error) =>
          Effect.andThen(
            hide,
            Effect.logWarning("Could not show the computer control indicator", error),
          ),
        ),
      );
    }),
  });
});
