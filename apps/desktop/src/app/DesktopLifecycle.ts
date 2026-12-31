import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

import type * as Electron from "electron";

import * as HostProcess from "@t3tools/shared/HostProcess";

import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import { stopChildProcessesBeforeExit, stopZygotesBeforeExit } from "./DesktopExitChildren.ts";
import { makeComponentLogger } from "./DesktopObservability.ts";
import * as DesktopShutdown from "./DesktopShutdown.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronProtocol from "../electron/ElectronProtocol.ts";
import * as ElectronTheme from "../electron/ElectronTheme.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopState from "./DesktopState.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";

export class DesktopLifecycleRelaunchError extends Schema.TaggedError<DesktopLifecycleRelaunchError>()(
  "DesktopLifecycleRelaunchError",
  {
    reason: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Desktop relaunch failed for reason "${this.reason}".`;
  }
}

export type DesktopLifecycleRuntimeServices =
  | DesktopEnvironment.DesktopEnvironment
  | DesktopShutdown.DesktopShutdown
  | DesktopState.DesktopState
  | DesktopWindow.DesktopWindow
  | ElectronApp.ElectronApp
  | ElectronTheme.ElectronTheme;

type DesktopLifecycleRegistrationServices =
  | DesktopLifecycleRuntimeServices
  | ElectronWindow.ElectronWindow;

/**
 * @effect-expect-leaking DesktopEnvironment | DesktopShutdown | DesktopState | DesktopWindow | ElectronApp | ElectronTheme | ElectronWindow
 */
export class DesktopLifecycle extends Context.Service<
  DesktopLifecycle,
  {
    readonly relaunch: (
      reason: string,
      channelSwitch?: {
        readonly execPath: string;
        /** Shown before exiting when the switch cannot finish; the user reopens the target. */
        readonly reportFailure: Effect.Effect<void>;
      },
    ) => Effect.Effect<void, never, DesktopLifecycleRuntimeServices>;
    readonly register: (
      isInstallActive: Effect.Effect<boolean>,
      /** Runs before a quit that the person started. False keeps the app open. */
      confirmQuit: Effect.Effect<boolean>,
      /** True once the update ends the app. `steps` run around the end of this app's own servers. */
      installOnQuit?: (steps: QuitInstallSteps) => Effect.Effect<boolean>,
    ) => Effect.Effect<void, never, Scope.Scope | DesktopLifecycleRegistrationServices>;
  }
>()("@t3tools/desktop/app/DesktopLifecycle") {}

const { logInfo: logLifecycleInfo, logError: logLifecycleError } =
  makeComponentLogger("desktop-lifecycle");

function addScopedListener<Args extends ReadonlyArray<unknown>>(
  target: unknown,
  eventName: string,
  listener: (...args: Args) => void,
  options: { readonly prepend?: boolean } = {},
): Effect.Effect<void, never, Scope.Scope> {
  const eventTarget = target as {
    on: (eventName: string, listener: (...args: Array<unknown>) => void) => unknown;
    prependListener: (eventName: string, listener: (...args: Array<unknown>) => void) => unknown;
    removeListener: (eventName: string, listener: (...args: Array<unknown>) => void) => unknown;
  };
  const untypedListener = listener as unknown as (...args: Array<unknown>) => void;
  return Effect.acquireRelease(
    Effect.sync(() => {
      if (options.prepend) eventTarget.prependListener(eventName, untypedListener);
      else eventTarget.on(eventName, untypedListener);
    }),
    () =>
      Effect.sync(() => {
        eventTarget.removeListener(eventName, untypedListener);
      }),
  ).pipe(Effect.asVoid);
}

const requestDesktopShutdownAndWait = Effect.fn("desktop.lifecycle.requestShutdownAndWait")(
  function* (
    afterBoundsFlush: Effect.Effect<void> = Effect.void,
  ): Effect.fn.Return<void, never, DesktopShutdown.DesktopShutdown | DesktopWindow.DesktopWindow> {
    const shutdown = yield* DesktopShutdown.DesktopShutdown;
    const desktopWindow = yield* DesktopWindow.DesktopWindow;
    yield* desktopWindow.flushMainWindowBounds;
    yield* afterBoundsFlush;
    yield* shutdown.request;
    yield* shutdown.awaitComplete;
  },
);

/** What a quit still has to do when an update takes over its end. */
export interface QuitInstallSteps {
  readonly beforeStop: Effect.Effect<void>;
  readonly afterStop: Effect.Effect<void>;
}

interface QuitState {
  phase: "running" | "asking" | "waiting" | "allowed";
  confirmation?: AbortController;
}

// Give the backend time to stop its children before falling back to Electron's immediate exit.
const SHUTDOWN_STALL_THRESHOLD = Duration.seconds(10);

type RunLifecycleEffect = <A, E>(
  effect: Effect.Effect<A, E, DesktopLifecycleRegistrationServices>,
  options?: { readonly signal: AbortSignal },
) => Promise<A>;

const withShutdownWatchdog = Effect.fn("desktop.lifecycle.withShutdownWatchdog")(function* (
  source: string,
  shutdown: Effect.Effect<
    void,
    never,
    DesktopShutdown.DesktopShutdown | DesktopWindow.DesktopWindow
  >,
) {
  const electronApp = yield* ElectronApp.ElectronApp;
  // A native dialog or a finalizer may keep running even after interruption.
  const watchdog = yield* Effect.forkDetach(
    Effect.sleep(SHUTDOWN_STALL_THRESHOLD).pipe(
      Effect.andThen(logLifecycleError("desktop shutdown stalled; exiting", { source })),
      Effect.andThen(electronApp.exit(0)),
    ),
    { startImmediately: true },
  );
  yield* shutdown;
  yield* Fiber.interrupt(watchdog);
});

const finishQuit = Effect.fn("desktop.lifecycle.finishQuit")(function* (
  quit: QuitState,
  source: "before-quit" | "SIGINT" | "SIGTERM",
) {
  const state = yield* DesktopState.DesktopState;
  const electronApp = yield* ElectronApp.ElectronApp;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  quit.phase = "waiting";
  quit.confirmation?.abort();
  yield* Ref.set(state.quitting, true);
  yield* Ref.set(state.quitClosedWindows, true);
  yield* logLifecycleInfo("desktop quit requested", { source });

  yield* withShutdownWatchdog(
    source,
    requestDesktopShutdownAndWait(
      electronWindow.destroyAll.pipe(
        Effect.catchCause((cause) =>
          logLifecycleError("failed to destroy windows before shutdown", { cause }),
        ),
      ),
    ),
  );
  quit.phase = "allowed";
  yield* electronApp.quit;
});

function handleBeforeQuit(
  event: Electron.Event,
  runEffect: RunLifecycleEffect,
  quit: QuitState,
  isInstallActive: () => boolean,
  confirmQuit: Effect.Effect<boolean>,
  installOnQuit: Effect.Effect<boolean>,
): void {
  if (quit.phase === "allowed") {
    void runEffect(
      Effect.flatMap(DesktopState.DesktopState, (state) => Ref.set(state.quitting, true)),
    );
    return;
  }

  event.preventDefault();
  if (quit.phase !== "running" || isInstallActive()) return;
  quit.phase = "asking";
  const confirmation = new AbortController();
  quit.confirmation = confirmation;
  void runEffect(confirmQuit, { signal: confirmation.signal }).then(
    (answer) => {
      if (quit.phase !== "asking") return;
      delete quit.confirmation;
      if (!answer) {
        quit.phase = "running";
        return;
      }
      void runEffect(
        Effect.flatMap(installOnQuit, (installing) => {
          if (!installing) return finishQuit(quit, "before-quit");
          if (quit.phase !== "asking") return Effect.void;
          quit.phase = "running";
          return Effect.flatMap(DesktopState.DesktopState, (state) =>
            Ref.set(state.quitClosedWindows, false),
          );
        }),
      );
    },
    () => {
      if (quit.phase !== "asking") return;
      delete quit.confirmation;
      quit.phase = "running";
      void runEffect(logLifecycleError("quit confirmation failed"));
    },
  );
}

function quitFromSignal(
  signal: "SIGINT" | "SIGTERM",
  runEffect: RunLifecycleEffect,
  quit: QuitState,
): void {
  if (quit.phase === "running" || quit.phase === "asking") {
    void runEffect(finishQuit(quit, signal));
  }
}

const make = (quit: QuitState): DesktopLifecycle["Service"] => ({
  relaunch: Effect.fn("desktop.lifecycle.relaunch")(function* (reason, channelSwitch) {
    const electronApp = yield* ElectronApp.ElectronApp;
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const state = yield* DesktopState.DesktopState;
    yield* logLifecycleInfo("desktop relaunch requested", { reason });
    yield* Effect.gen(function* () {
      yield* Effect.yieldNow;
      if (!channelSwitch && (quit.phase === "running" || quit.phase === "asking")) {
        quit.phase = "waiting";
        quit.confirmation?.abort();
      }
      yield* Ref.set(state.quitting, true);
      const shutdown = requestDesktopShutdownAndWait();
      yield* channelSwitch
        ? shutdown.pipe(Effect.timeout(SHUTDOWN_STALL_THRESHOLD))
        : withShutdownWatchdog("relaunch", shutdown);
      if (environment.isDevelopment && !channelSwitch) {
        yield* electronApp.exit(75);
        return;
      }
      // Startup already acted on the app link that launched it; passing it on replays it.
      const appLinkPrefix = `${ElectronProtocol.getDesktopLinkScheme(environment.isDevelopment)}:`;
      const args = yield* HostProcess.Arguments;
      yield* electronApp.relaunch({
        execPath: channelSwitch?.execPath ?? (yield* HostProcess.ExecutablePath),
        args: channelSwitch
          ? []
          : args.slice(1).filter((arg) => !arg.toLowerCase().startsWith(appLinkPrefix)),
      });
      yield* electronApp.exit(0);
    }).pipe(
      Effect.catchCause((cause) => {
        const error = new DesktopLifecycleRelaunchError({ reason, cause });
        const logged = logLifecycleError(error.message, { error });
        if (!channelSwitch) return logged;
        // Teardown may already have stopped the backend. Release the profile even if the dialog fails.
        return logged.pipe(
          Effect.andThen(channelSwitch.reportFailure),
          Effect.ensuring(electronApp.exit(1)),
        );
      }),
      Effect.forkDetach,
      Effect.asVoid,
    );
  }),
  register: Effect.fn("desktop.lifecycle.register")(function* (
    isInstallActive,
    confirmQuit,
    installOnQuit = () => Effect.succeed(false),
  ) {
    const desktopWindow = yield* DesktopWindow.DesktopWindow;
    const electronWindow = yield* ElectronWindow.ElectronWindow;
    const electronApp = yield* ElectronApp.ElectronApp;
    const electronTheme = yield* ElectronTheme.ElectronTheme;
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const state = yield* DesktopState.DesktopState;
    const context = yield* Effect.context<DesktopLifecycleRegistrationServices>();
    const runEffect = Effect.runPromiseWith(context);
    yield* electronTheme.onUpdated(() => {
      void runEffect(
        desktopWindow.syncAppearance.pipe(Effect.withSpan("desktop.lifecycle.themeUpdated")),
      );
    });
    yield* electronApp.onBeforeQuitForUpdate(() => {
      // Electron's updater owns the remaining quit/install/relaunch sequence.
      // Cancelling the following app "before-quit" event breaks that sequence,
      // most visibly on macOS where the native updater performs the relaunch.
      quit.phase = "allowed";
      quit.confirmation?.abort();
      // The updater's quit closes the windows too and waits for them. destroyAll
      // ends that wait when a page does not answer.
      void runEffect(
        electronWindow.destroyAll.pipe(
          Effect.andThen(logLifecycleInfo("allowing updater-controlled quit")),
          Effect.catchCause((cause) =>
            logLifecycleError("failed to destroy windows before updater quit", { cause }),
          ),
          Effect.withSpan("desktop.lifecycle.beforeQuitForUpdate"),
        ),
      );
    });
    yield* electronApp.on("before-quit", (event: Electron.Event) => {
      // Linux runs dpkg asynchronously. On macOS and Windows, hold-to-quit has already hidden the windows.
      handleBeforeQuit(
        event,
        runEffect,
        quit,
        () => environment.platform === "linux" && Effect.runSyncWith(context)(isInstallActive),
        confirmQuit,
        installOnQuit({
          beforeStop: desktopWindow.flushMainWindowBounds.pipe(
            Effect.andThen(Ref.set(state.quitClosedWindows, true)),
          ),
          // Without a relaunch, the Mac updater ends the app by a plain quit. Nothing may hold it.
          afterStop:
            environment.platform === "darwin"
              ? Effect.suspend(() => {
                  quit.phase = "allowed";
                  return electronWindow.destroyAll.pipe(Effect.ignoreCause({ log: true }));
                })
              : Effect.void,
        }),
      );
    });
    yield* electronApp.on("activate", () => {
      void runEffect(
        Effect.gen(function* () {
          const state = yield* DesktopState.DesktopState;
          if (yield* Ref.get(state.quitting)) return;
          yield* desktopWindow.activate;
        }).pipe(Effect.withSpan("desktop.lifecycle.activate")),
      );
    });
    yield* electronApp.on("window-all-closed", () => {
      void runEffect(
        Effect.gen(function* () {
          const app = yield* ElectronApp.ElectronApp;
          const state = yield* DesktopState.DesktopState;
          if (environment.platform !== "darwin" && !(yield* Ref.get(state.quitting))) {
            yield* app.quit;
          }
        }).pipe(Effect.withSpan("desktop.lifecycle.windowAllClosed")),
      );
    });

    // Electron can exit without before-quit, e.g. when the X11/Wayland connection drops.
    // Children (the backend too) get SIGTERM while main still holds an AppImage mount open.
    // Prepended so the record is buffered before the trace sink's own exit flush runs.
    yield* addScopedListener(
      process,
      "exit",
      (exitCode: number) => {
        Effect.runSyncWith(context)(
          Effect.gen(function* () {
            const shutdown = yield* DesktopShutdown.DesktopShutdown;
            // "allowed" without a finished shutdown is the updater's quit; its relaunched app is a child.
            if (quit.phase === "allowed" || (yield* shutdown.isComplete)) return;
            const attributes = { exitCode, quitPhase: quit.phase };
            yield* Effect.gen(function* () {
              yield* logLifecycleError(
                "desktop main process exiting before shutdown completed",
                attributes,
              );
              if (environment.platform !== "linux") return;
              const killed = stopChildProcessesBeforeExit(process.pid);
              yield* Effect.annotateCurrentSpan({ killedChildPids: killed });
            }).pipe(Effect.withSpan("desktop.lifecycle.exit", { attributes }));
          }),
        );
      },
      { prepend: true },
    );

    if (environment.platform !== "win32") {
      yield* addScopedListener(process, "SIGINT", () => {
        quitFromSignal("SIGINT", runEffect, quit);
      });
      yield* addScopedListener(process, "SIGTERM", () => {
        quitFromSignal("SIGTERM", runEffect, quit);
      });
    }

    // Unscoped: the app scope closes before Electron exits, and every exit path must run this.
    if (environment.platform === "linux" && Option.isSome(environment.appImagePath)) {
      yield* Effect.sync(() => {
        process.once("exit", () => stopZygotesBeforeExit(process.pid));
      });
    }
  }),
});

export const layer = Layer.sync(DesktopLifecycle, () => make({ phase: "running" }));
