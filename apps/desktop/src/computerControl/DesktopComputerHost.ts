import {
  type ComputerPermissionInput,
  DesktopComputerCommand,
  DesktopComputerEvent,
} from "@t3tools/contracts/computerControl";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

export interface ComputerApproval {
  readonly read: Effect.Effect<boolean>;
  /** Asks the person in this app's own window. */
  readonly ask: Effect.Effect<boolean>;
  readonly forget: Effect.Effect<void>;
  /** Whether a yes ends when Fox closes, because nothing here can keep it safely. */
  readonly untilQuit?: Effect.Effect<boolean>;
}

const decodeCommand = Schema.decodeUnknownOption(Schema.fromJsonString(DesktopComputerCommand));
const encodeEvent = Schema.encodeSync(Schema.fromJsonString(DesktopComputerEvent));

/** The desktop side of computer control. The server lets no agent act before `indicatorShown`. */
export class DesktopComputerHost extends Context.Service<
  DesktopComputerHost,
  {
    readonly events: Stream.Stream<Uint8Array>;
    readonly handleCommandLine: (line: string) => Effect.Effect<void>;
    /** The person pressed the button of a page in this app that explains computer control. */
    readonly allowFromPage: Effect.Effect<void>;
    /** Whether an agent uses the computer now, so its indicator is on the screen. */
    readonly inUse: Effect.Effect<boolean>;
    /** Works without the server: this app holds the yes, and the note stops it after a restart. */
    readonly turnOffSuperAgent: Effect.Effect<void>;
  }
>()("@t3tools/desktop/computerControl/DesktopComputerHost") {}

export const makeWith = Effect.fn("desktop.computerHost.makeWith")(function* <E>(ports: {
  readonly show: (title: string, onStop: () => void, superAgent: boolean) => Effect.Effect<void, E>;
  readonly nameApp: (app: string) => void;
  readonly setPaused: (paused: boolean) => void;
  readonly hide: () => void;
  readonly recording: {
    readonly show: (
      onAction: (action: "pause" | "resume" | "stop") => void,
    ) => Effect.Effect<void, E>;
    readonly setPaused: (paused: boolean) => Effect.Effect<void, E>;
    readonly hide: () => void;
  };
  readonly helpWithPermission: (input: ComputerPermissionInput) => Effect.Effect<unknown>;
  readonly approval: ComputerApproval & { readonly allowFromPage: Effect.Effect<void> };
  readonly superAgent: ComputerApproval;
  /** Written at every turn off, also by a server that cannot reach this app. */
  readonly superAgentOff: {
    readonly note: Effect.Effect<void>;
    readonly noted: Effect.Effect<boolean>;
  };
}) {
  const outbox = yield* PubSub.unbounded<DesktopComputerEvent>();
  const lineEncoder = new TextEncoder();
  let inUse = false;
  const hideNow = () => {
    inUse = false;
    ports.hide();
  };
  const hide = Effect.sync(hideNow);
  const hideRecording = Effect.sync(() => ports.recording.hide());
  yield* Effect.addFinalizer(() => Effect.andThen(hide, hideRecording));
  const scope = yield* Effect.scope;
  const answering = (
    approval: ComputerApproval,
    event: (
      yes: boolean,
      asked: boolean,
    ) => DesktopComputerEvent & { type: "approval" | "superAgent" },
  ) => {
    let asking = false;
    let turn: number | undefined;
    /** A yes from before the last of these comes too late. */
    let offs = 0;
    const answer = Effect.fnUntraced(function* (
      yes: boolean,
      asked: { readonly offs: number } | undefined,
    ) {
      const untilQuit = approval.untilQuit !== undefined && (yield* approval.untilQuit);
      yield* Effect.sync(() => {
        const on = yes && (asked === undefined || asked.offs === offs);
        PubSub.publishUnsafe(outbox, {
          ...event(on, asked !== undefined),
          ...(untilQuit ? { untilQuit } : {}),
          ...(asked === undefined || turn === undefined ? {} : { turn }),
        });
      });
    });
    return {
      check: Effect.fnUntraced(function* (ask: boolean, turnNow?: number) {
        if (!ask) {
          const now = offs;
          const yes = yield* approval.read;
          yield* answer(yes && now === offs, undefined);
          return;
        }
        turn = turnNow;
        if (asking) return;
        asking = true;
        const now = offs;
        // In the background, because Stop and the indicator use the same pipe.
        yield* approval.ask.pipe(
          Effect.ensuring(
            Effect.sync(() => {
              asking = false;
            }),
          ),
          Effect.flatMap((yes) => answer(yes, { offs: now })),
          Effect.forkIn(scope),
        );
      }),
      // In the background, because it may show the person a message.
      forget: Effect.suspend(() => {
        offs += 1;
        return approval.forget.pipe(Effect.forkIn(scope, { startImmediately: true }));
      }),
    };
  };
  const controlYes = answering(ports.approval, (approved, asked) => ({
    type: "approval",
    approved,
    asked,
  }));
  const superAgentYes = answering(ports.superAgent, (on, asked) => ({
    type: "superAgent",
    on,
    asked,
  }));

  if (yield* ports.superAgentOff.noted) yield* superAgentYes.forget;

  return DesktopComputerHost.of({
    allowFromPage: ports.approval.allowFromPage,
    inUse: Effect.sync(() => inUse),
    turnOffSuperAgent: superAgentYes.forget.pipe(
      Effect.andThen(ports.superAgentOff.note),
      Effect.andThen(
        PubSub.publish<DesktopComputerEvent>(outbox, {
          type: "superAgent",
          on: false,
          asked: false,
          off: true,
        }),
      ),
      Effect.asVoid,
    ),
    events: Stream.fromPubSub(outbox).pipe(
      Stream.map((event) => lineEncoder.encode(`${encodeEvent(event)}\n`)),
      Stream.ensuring(Effect.andThen(hide, hideRecording)),
    ),
    handleCommandLine: Effect.fn("desktop.computerHost.handleCommandLine")(function* (line) {
      const command = decodeCommand(line);
      if (Option.isNone(command)) return;
      if (command.value.type === "hideIndicator") return yield* hide;
      if (command.value.type === "hideRecording") return yield* hideRecording;
      if (command.value.type === "setRecording") {
        return yield* ports.recording
          .setPaused(command.value.paused)
          .pipe(
            Effect.catch((error) =>
              Effect.logWarning("Could not change the recording sign", error),
            ),
          );
      }
      if (command.value.type === "showRecording") {
        const act = (action: "pause" | "resume" | "stop") => {
          PubSub.publishUnsafe<DesktopComputerEvent>(outbox, { type: "recording", action });
        };
        return yield* ports.recording.show(act).pipe(
          Effect.andThen(PubSub.publish<DesktopComputerEvent>(outbox, { type: "recordingShown" })),
          Effect.asVoid,
          Effect.catch((error) =>
            Effect.andThen(
              hideRecording,
              Effect.logWarning("Could not show the recording sign", error),
            ),
          ),
        );
      }
      if (command.value.type === "nameApp") {
        const { app } = command.value;
        return yield* Effect.sync(() => ports.nameApp(app));
      }
      if (command.value.type === "setPaused") {
        const { paused } = command.value;
        return yield* Effect.sync(() => ports.setPaused(paused));
      }
      if (command.value.type === "forgetApproval") return yield* controlYes.forget;
      if (command.value.type === "checkApproval") return yield* controlYes.check(command.value.ask);
      if (command.value.type === "forgetSuperAgent") return yield* superAgentYes.forget;
      if (command.value.type === "checkSuperAgent") {
        return yield* superAgentYes.check(command.value.ask, command.value.turn);
      }
      if (command.value.type === "helpWithPermission") {
        // In the background, because Stop uses the same pipe.
        yield* ports.helpWithPermission(command.value).pipe(Effect.forkIn(scope));
        return;
      }
      const { title, superAgent = false } = command.value;
      const stop = () => {
        hideNow();
        PubSub.publishUnsafe<DesktopComputerEvent>(outbox, { type: "stop" });
      };
      inUse = true;
      yield* ports.show(title, stop, superAgent).pipe(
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
