import { type DesktopQuickTerminalState, QUICK_TERMINAL_MENU_ACTION } from "@t3tools/contracts/ipc";
import type { SnapShotKeyChord } from "@t3tools/contracts/settings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as Electron from "electron";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { makeComponentLogger } from "../app/DesktopObservability.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import {
  isWaylandSession,
  snapShotShortcutRegistrationFailureMessage,
  snapShotShortcutSystemConflict,
  toElectronAccelerator,
} from "../snapShot/snapShot.ts";
import * as DesktopWindow from "./DesktopWindow.ts";

const { logWarning } = makeComponentLogger("desktop-quick-terminal");

/** The system-wide shortcut of the quick terminal. The main window's page draws the terminal. */
export class QuickTerminal extends Context.Service<
  QuickTerminal,
  {
    readonly initialize: Effect.Effect<void>;
    readonly configure: (
      shortcut: SnapShotKeyChord | null,
    ) => Effect.Effect<DesktopQuickTerminalState>;
    readonly state: Effect.Effect<DesktopQuickTerminalState>;
  }
>()("@t3tools/desktop/window/QuickTerminal") {}

/** @public */
export const make = Effect.fn("desktop.quickTerminal.make")(function* (
  shortcuts: Pick<Electron.GlobalShortcut, "register" | "unregister">,
) {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const clientSettings = yield* DesktopClientSettings.DesktopClientSettings;
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  const supported = !isWaylandSession(environment.platform, process.env);
  let accelerator: string | null = null;
  let message: string | null = null;

  const toggle = Effect.gen(function* () {
    if (Option.isNone(yield* electronWindow.main)) return yield* desktopWindow.activate;
    yield* desktopWindow.dispatchMenuAction(QUICK_TERMINAL_MENU_ACTION, { reveal: false });
  }).pipe(
    Effect.catchCause((cause) => logWarning("failed to toggle the quick terminal", { cause })),
  );

  const register = (next: string) => {
    try {
      return shortcuts.register(next, () => void runFork(toggle));
    } catch {
      return false;
    }
  };
  const release = () => {
    if (accelerator !== null) shortcuts.unregister(accelerator);
    accelerator = null;
  };
  yield* Effect.addFinalizer(() => Effect.sync(release));

  const state = Effect.sync(() => ({ supported, registered: accelerator !== null, message }));
  const configure = Effect.fn("desktop.quickTerminal.configure")(function* (
    shortcut: SnapShotKeyChord | null,
  ) {
    if (!supported) return yield* state;
    const next = shortcut === null ? null : toElectronAccelerator(shortcut);
    message = null;
    if (shortcut === null) release();
    else if (next !== null && next !== accelerator) {
      message = snapShotShortcutSystemConflict(shortcut);
      if (message === null && register(next)) {
        release();
        accelerator = next;
      } else {
        message ??= snapShotShortcutRegistrationFailureMessage(shortcut, environment.platform);
      }
    }
    return yield* state;
  });

  return QuickTerminal.of({
    initialize: clientSettings.get.pipe(
      Effect.flatMap((stored) =>
        configure(Option.isSome(stored) ? stored.value.quickTerminalShortcut : null),
      ),
      Effect.catch((error) =>
        logWarning("could not read the quick terminal shortcut", { message: error.message }),
      ),
      Effect.asVoid,
    ),
    configure,
    state,
  });
});

export const layer = Layer.effect(
  QuickTerminal,
  Effect.suspend(() => make(Electron.globalShortcut)),
);
