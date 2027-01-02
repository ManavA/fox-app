import {
  DESKTOP_SERVICE_SECRET_FILE,
  DesktopServiceOutcome,
  END_TERMINALS_FILE,
  OPEN_RUNNING_WORK_MENU_ACTION,
  STOPPED_WORK_FILE,
  TERMINAL_HOST_DIRECTORY,
} from "@t3tools/contracts/desktopBootstrap";
import { fromLenientJson } from "@t3tools/shared/schemaJson";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type * as Electron from "electron";
import { msg } from "gt-i18n";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopObservability from "../app/DesktopObservability.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as DesktopComputerHost from "../computerControl/DesktopComputerHost.ts";
import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as ElectronPowerMonitor from "../electron/ElectronPowerMonitor.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { m } from "../i18n/messages.ts";
import { PERMISSION_CARD_OPEN_FILE } from "../permissions/MacPermission.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import * as DesktopBackendConfiguration from "./DesktopBackendConfiguration.ts";
import * as DesktopHomeOwner from "./DesktopHomeOwner.ts";
import * as DesktopServerExposure from "./DesktopServerExposure.ts";

const { logInfo, logWarning } = DesktopObservability.makeComponentLogger(
  "desktop-background-service",
);

// Copying the app and a graceful stop of the old service each take minutes on a slow machine.
const COMMAND_TIMEOUT = Duration.minutes(10);
// A new build may first upgrade the database.
const START_TIMEOUT = Duration.minutes(5);
const START_POLL_INTERVAL = Duration.millis(250);

const decodeOutcome = Schema.decodeUnknownEffect(Schema.fromJsonString(DesktopServiceOutcome));
const decodeServerSettings = Schema.decodeEffect(
  fromLenientJson(Schema.Struct({ enableComputerControl: Schema.optionalKey(Schema.Unknown) })),
);

export class DesktopBackgroundServiceError extends Schema.TaggedError<DesktopBackgroundServiceError>()(
  "DesktopBackgroundServiceError",
  { detail: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return this.detail;
  }
}

export interface RunningService {
  readonly pid: number;
  readonly port: number;
}

export interface ServiceActivity {
  readonly working: boolean;
  readonly commandRunning?: boolean;
}

export class DesktopBackgroundService extends Context.Service<
  DesktopBackgroundService,
  {
    readonly supported: boolean;
    /** The service that owns this app's data folder now. */
    readonly running: Effect.Effect<Option.Option<RunningService>>;
    /** Whether this launch uses the service: one runs, or the person chose to keep agents working. */
    readonly wanted: Effect.Effect<boolean>;
    /** Whether this app uses the service and not a server of its own. */
    readonly joined: Ref.Ref<boolean>;
    /** Makes the service run this app's build and settings, or with `check` says whether it does. */
    readonly reconcile: (options: {
      readonly check: boolean;
    }) => Effect.Effect<DesktopServiceOutcome["outcome"], DesktopBackgroundServiceError>;
    readonly awaitRunning: Effect.Effect<RunningService, DesktopBackgroundServiceError>;
    readonly secret: Effect.Effect<string, DesktopBackgroundServiceError>;
    /** For another server to take over: shells that outlive a server go on. */
    readonly remove: Effect.Effect<void, DesktopBackgroundServiceError>;
    /** Asks what to do with running work where the person has not chosen yet. False keeps Fox open. */
    readonly confirmQuit: (activity: Effect.Effect<ServiceActivity>) => Effect.Effect<boolean>;
    /**
     * Moves work to the service if the person keeps agents working, or back to this app's own server
     * while computer control is on, which needs this app. Only once nothing runs.
     */
    readonly handoffWhenIdle: (
      activity: Effect.Effect<ServiceActivity>,
      handoffs: { readonly toService: Effect.Effect<void>; readonly toApp: Effect.Effect<void> },
    ) => Effect.Effect<void>;
    /** Runs `operation` if this app still uses the service, and keeps it from moving meanwhile. */
    readonly whileJoined: <E, R>(operation: Effect.Effect<void, E, R>) => Effect.Effect<void, E, R>;
    /** Before this app's own server stops: tells it whether shells that could go on end with it. */
    readonly prepareQuit: Effect.Effect<void>;
    /** Does what the person chose, once this app's own server has stopped. */
    readonly finishQuit: Effect.Effect<void>;
  }
>()("@t3tools/desktop/backend/DesktopBackgroundService") {}

const KEEP_WORKING_RESPONSE = 0;
const STOP_EVERYTHING_RESPONSE = 1;
const REVIEW_WORK_RESPONSE = 3;

const LEAVE_RESPONSE = 0;

const computerPrompt = (): Electron.MessageBoxOptions => ({
  type: "warning",
  message: m(msg("An agent is controlling this computer")),
  detail: m(msg("Agents can no longer control this computer after you quit.")),
  buttons: [m(msg("Quit")), m(msg("Cancel"))],
  defaultId: 1,
  cancelId: 1,
});

const quitPrompt = (
  joined: boolean,
  commandRunning: boolean,
  computerControl: boolean,
): Electron.MessageBoxOptions => ({
  type: "question",
  message: m(msg("Keep your work running after you quit?")),
  detail: [
    m(msg("Agents and terminals can go on in the background while Fox is closed.")),
    ...(!joined && commandRunning
      ? [
          m(
            msg(
              "A running agent command starts again when the background service takes over. Running terminal commands stop.",
            ),
          ),
        ]
      : []),
    ...(computerControl
      ? [m(msg("Agents can no longer control this computer after you quit."))]
      : []),
    m(msg("Fox remembers your answer. You can change it in Settings → General.")),
  ].join("\n\n"),
  buttons: [
    m(msg("Keep working")),
    m(msg("Stop everything")),
    m(msg("Cancel")),
    m(msg("Review running work")),
  ],
  defaultId: KEEP_WORKING_RESPONSE,
  cancelId: 2,
});

export const makeWith = Effect.fn("desktop.backgroundService.makeWith")(function* (ports: {
  /** How this app would run a server of its own; the service must answer in the same places. */
  readonly endpoint: Effect.Effect<DesktopServerExposure.DesktopServerExposureBackendConfig>;
  /** The port that paired devices know, when `endpoint` has another one and it is free now. */
  readonly freeUsualPort: Effect.Effect<number | undefined>;
  readonly hostScope: Effect.Effect<string>;
  readonly ask: (
    options: Electron.MessageBoxOptions,
  ) => Effect.Effect<number | undefined, ElectronDialog.ElectronDialogShowMessageBoxError>;
  readonly showError: (title: string, content: string) => Effect.Effect<void>;
  readonly showApp: Effect.Effect<void>;
  readonly showRunningWork: Effect.Effect<void>;
  readonly computerInUse: Effect.Effect<boolean>;
  /** The computer itself restarts or shuts down. */
  readonly poweringOff: Effect.Effect<boolean>;
}) {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const settings = yield* DesktopAppSettings.DesktopAppSettings;
  const { backendReady, quitting, quitClosedWindows } = yield* DesktopState.DesktopState;
  const fileSystem = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const homeOwnerContext = yield* Effect.context<
    FileSystem.FileSystem | Path.Path | DesktopEnvironment.DesktopEnvironment
  >();
  const joined = yield* Ref.make(false);
  const quitAction = yield* Ref.make<"keep" | "stop" | undefined>(undefined);
  // The Windows app has no `t3.exe` that the scheduled task could run.
  const supported =
    environment.isPackaged &&
    !environment.isDevelopment &&
    (environment.platform === "darwin" || environment.platform === "linux");

  const running = Effect.gen(function* () {
    if (!supported || !(yield* DesktopHomeOwner.isHomeOwnershipLocked())) {
      return Option.none<RunningService>();
    }
    return Option.filter(
      yield* DesktopHomeOwner.readLiveHomeOwner(),
      (owner) => owner.serviceManaged === true,
    );
  }).pipe(Effect.provideContext(homeOwnerContext));

  // The service has no channel to this app, through which agents control the computer.
  const computerControlOn = fileSystem.readFileString(environment.serverSettingsPath).pipe(
    Effect.flatMap(decodeServerSettings),
    Effect.map((value) => value.enableComputerControl === true),
    Effect.orElseSucceed(() => false),
  );

  const wanted = Effect.gen(function* () {
    if (!supported) return false;
    if (Option.isSome(yield* running)) return true;
    return (yield* settings.get).quitAction === "keep" && !(yield* computerControlOn);
  });

  const runCli = Effect.fn("desktop.backgroundService.runCli")(
    function* (args: ReadonlyArray<string>) {
      const handle = yield* spawner.spawn(
        ChildProcess.make(
          process.execPath,
          [environment.backendEntryPath, "service", ...args, "--base-dir", environment.baseDir],
          {
            stdin: "ignore",
            env: {
              ...DesktopBackendConfiguration.backendChildEnvPatch(),
              ELECTRON_RUN_AS_NODE: "1",
              T3CODE_HOME: environment.baseDir,
              T3_BOOT_SERVICE_UNIT: undefined,
              T3_SERVICE_LAUNCHER_CONTEXT: undefined,
            },
            extendEnv: true,
          },
        ),
      );
      const [stdout, stderr, code] = yield* Effect.all(
        [
          handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
          handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
          handle.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      if (code !== 0) {
        return yield* new DesktopBackgroundServiceError({
          detail: stderr.trim() || stdout.trim() || `The command ended with code ${code}.`,
        });
      }
      return stdout.trim();
    },
    Effect.scoped,
    Effect.timeout(COMMAND_TIMEOUT),
    Effect.mapError((cause) =>
      cause._tag === "DesktopBackgroundServiceError"
        ? cause
        : new DesktopBackgroundServiceError({ detail: cause.message, cause }),
    ),
    Effect.tapError((error) => logWarning("service command failed", { error: error.message })),
  );

  const reconcile = Effect.fn("desktop.backgroundService.reconcile")(function* (options: {
    readonly check: boolean;
    readonly port?: number | undefined;
  }) {
    const exposure = yield* ports.endpoint;
    const output = yield* runCli([
      "app",
      "--host",
      exposure.bindHost,
      "--port",
      String(options.port ?? exposure.port),
      "--tailscale-serve-port",
      String(exposure.tailscaleServePort),
      "--host-scope",
      yield* ports.hostScope,
      ...(exposure.tailscaleServeEnabled ? ["--tailscale-serve"] : []),
      ...(options.check ? ["--check"] : []),
    ]);
    const { outcome } = yield* decodeOutcome(output.slice(output.lastIndexOf("\n") + 1)).pipe(
      Effect.mapError((cause) => new DesktopBackgroundServiceError({ detail: output, cause })),
    );
    yield* logInfo("background service checked", { outcome, check: options.check });
    return outcome;
  });

  const awaitRunning = Effect.gen(function* () {
    while (true) {
      const service = yield* running;
      if (Option.isSome(service)) return service.value;
      yield* Effect.sleep(START_POLL_INTERVAL);
    }
  }).pipe(
    Effect.timeoutOrElse({
      duration: START_TIMEOUT,
      orElse: () =>
        Effect.fail(
          new DesktopBackgroundServiceError({
            detail: `The background service did not start. Its log is ${environment.path.join(environment.logDir, "boot-service.log")}.`,
          }),
        ),
    }),
  );

  const secret = fileSystem
    .readFileString(
      environment.path.join(environment.stateDir, "secrets", DESKTOP_SERVICE_SECRET_FILE),
    )
    .pipe(
      Effect.map((text) => text.trim()),
      Effect.mapError(
        (cause) =>
          new DesktopBackgroundServiceError({
            detail: "Fox could not read the sign-in for its background service.",
            cause,
          }),
      ),
    );

  const remove = runCli(["uninstall", "--keep-terminals"]).pipe(Effect.asVoid);

  // macOS and the card restart Fox to apply a permission, so the person does not leave.
  const permissionCardOpen = fileSystem
    .exists(environment.path.join(environment.stateDir, PERMISSION_CARD_OPEN_FILE))
    .pipe(Effect.orElseSucceed(() => false));

  const handoffLock = yield* Semaphore.make(1);
  // Not the lock above: replacing the service can take minutes, and quitting must not wait for it.
  const serviceLock = yield* Semaphore.make(1);
  const handoffWhenIdle = (
    activity: Effect.Effect<ServiceActivity>,
    handoffs: { readonly toService: Effect.Effect<void>; readonly toApp: Effect.Effect<void> },
  ) =>
    handoffLock.withPermit(
      Effect.gen(function* () {
        if (!supported || !(yield* Ref.get(backendReady))) return;
        const toApp = yield* Ref.get(joined);
        const wantsMove = Effect.gen(function* () {
          if (yield* Ref.get(quitting)) return false;
          if (toApp) return yield* computerControlOn;
          const current = yield* settings.get;
          return (
            current.localEnvironmentEnabled &&
            current.quitAction === "keep" &&
            !(yield* computerControlOn)
          );
        });
        if (!(yield* wantsMove) || (yield* activity).working || !(yield* wantsMove)) return;
        yield* toApp
          ? serviceLock.withPermitsIfAvailable(1)(handoffs.toApp).pipe(Effect.asVoid)
          : handoffs.toService;
      }),
    );
  const whileJoined = <E, R>(operation: Effect.Effect<void, E, R>) =>
    serviceLock.withPermit(
      Effect.flatMap(Ref.get(joined), (isJoined) => (isJoined ? operation : Effect.void)),
    );
  const confirmQuit = (activity: Effect.Effect<ServiceActivity>) =>
    handoffLock.withPermit(
      Effect.gen(function* () {
        const current = yield* settings.get;
        const inUse = (yield* ports.computerInUse) && !(yield* permissionCardOpen);
        // A question needs a window, and an agent can control the computer without one.
        if (inUse) yield* ports.showApp;
        const mayLeave = Effect.gen(function* () {
          if (!inUse) return true;
          const response = yield* ports.ask(computerPrompt());
          return response === undefined || response === LEAVE_RESPONSE;
        });
        if (!supported || !current.localEnvironmentEnabled) return yield* mayLeave;
        const isJoined = yield* Ref.get(joined);
        if (current.quitAction !== "ask") {
          if (
            current.quitAction === "keep" &&
            !isJoined &&
            (yield* Ref.get(backendReady)) &&
            !(yield* computerControlOn)
          ) {
            yield* ports.showApp;
            yield* ports.showError(
              m(msg("Fox is still working")),
              m(
                msg(
                  "Quit again after the agents and terminals finish and the background service starts.",
                ),
              ),
            );
            return false;
          }
          if (!(yield* mayLeave)) return false;
          yield* Ref.set(quitAction, current.quitAction);
          return true;
        }
        if (yield* permissionCardOpen) return true;
        if (!isJoined && !(yield* Ref.get(backendReady))) return yield* mayLeave;
        const ownWork = isJoined ? undefined : yield* activity;
        // Without a window nothing would ask, and the agents would stop unannounced.
        if (ownWork?.working && !inUse) yield* ports.showApp;
        const response = yield* ports.ask(
          quitPrompt(
            isJoined,
            ownWork?.commandRunning === true,
            inUse || (!isJoined && (yield* computerControlOn)),
          ),
        );
        if (response === undefined) return true;
        if (response === REVIEW_WORK_RESPONSE) {
          yield* ports.showRunningWork;
          return false;
        }
        if (response !== KEEP_WORKING_RESPONSE && response !== STOP_EVERYTHING_RESPONSE) {
          yield* ports.showApp;
          return false;
        }
        const chosen = response === KEEP_WORKING_RESPONSE ? "keep" : "stop";
        yield* Ref.set(quitAction, chosen);
        yield* settings.setQuitAction(chosen);
        return true;
      }).pipe(
        Effect.catch((error) =>
          logWarning("could not ask about quitting", { error: error.message }).pipe(
            Effect.as(true),
          ),
        ),
        Effect.withSpan("desktop.backgroundService.confirmQuit"),
      ),
    );

  const prepareQuit = Effect.gen(function* () {
    // A restart, an update and the permission card open Fox again.
    if (!(yield* Ref.get(quitClosedWindows)) || (yield* permissionCardOpen)) return;
    if ((yield* Ref.get(quitAction)) === "stop" && !(yield* ports.poweringOff)) {
      yield* fileSystem.writeFileString(
        environment.path.join(environment.stateDir, STOPPED_WORK_FILE),
        "",
      );
    }
    if (yield* Ref.get(joined)) return;
    const action = (yield* Ref.get(quitAction)) ?? (yield* settings.get).quitAction;
    const directory = environment.path.join(environment.stateDir, TERMINAL_HOST_DIRECTORY);
    if (action === "keep" || !(yield* fileSystem.exists(directory))) return;
    yield* fileSystem.writeFileString(environment.path.join(directory, END_TERMINALS_FILE), "");
  }).pipe(
    Effect.catch((error) => logWarning("work may go on after quitting", { error: error.message })),
    Effect.withSpan("desktop.backgroundService.prepareQuit"),
  );

  const finishQuit = Effect.gen(function* () {
    const action = yield* Ref.get(quitAction);
    if (action === "keep" && Option.isNone(yield* running)) {
      // No window uses the old port any more.
      yield* reconcile({ check: false, port: yield* ports.freeUsualPort }).pipe(
        Effect.catch((error) =>
          ports.showError(
            m(msg("Fox could not keep your agents working")),
            `${error.message}\n\n${m(msg("Open Fox again to go on with them."))}`,
          ),
        ),
      );
    }
    if (action === "stop" && (yield* Ref.get(joined))) {
      yield* runCli(["uninstall"]).pipe(
        Effect.catch((error) =>
          ports.showError(
            m(msg("Fox could not stop its background service")),
            `${error.message}\n\n${m(msg("Agents and terminals may still be running. Open Fox and quit again to retry."))}`,
          ),
        ),
      );
    }
  }).pipe(Effect.withSpan("desktop.backgroundService.finishQuit"));

  return DesktopBackgroundService.of({
    supported,
    running,
    wanted,
    joined,
    reconcile,
    awaitRunning,
    secret,
    remove,
    confirmQuit,
    handoffWhenIdle,
    whileJoined,
    prepareQuit,
    finishQuit,
  });
});

export const layer = Layer.effect(
  DesktopBackgroundService,
  Effect.gen(function* () {
    const serverExposure = yield* DesktopServerExposure.DesktopServerExposure;
    const configuration = yield* DesktopBackendConfiguration.DesktopBackendConfiguration;
    const dialog = yield* ElectronDialog.ElectronDialog;
    const desktopWindow = yield* DesktopWindow.DesktopWindow;
    const electronWindow = yield* ElectronWindow.ElectronWindow;
    const { platform } = yield* DesktopEnvironment.DesktopEnvironment;
    const { inUse } = yield* DesktopComputerHost.DesktopComputerHost;
    const powerMonitor = yield* ElectronPowerMonitor.ElectronPowerMonitor;
    let poweringOff = false;
    yield* powerMonitor.onSimpleEvent("shutdown", () => {
      poweringOff = true;
    });
    return yield* makeWith({
      computerInUse: inUse,
      poweringOff: Effect.sync(() => poweringOff),
      endpoint: serverExposure.backendConfig,
      freeUsualPort: serverExposure.freeUsualPort,
      hostScope: configuration.hostScope,
      ask: Effect.fn("desktop.backgroundService.ask")(function* (options) {
        const owner = Option.getOrUndefined(yield* electronWindow.focusedMainOrFirst);
        // Electron uses a synchronous dialog on macOS without a window to attach it to.
        if (platform === "darwin") {
          if (owner === undefined) return undefined;
          // The hold-to-quit shortcut can leave the parent transparent.
          owner.setOpacity(1);
          yield* electronWindow.reveal(owner);
          if (owner.isDestroyed()) return undefined;
        }
        return (yield* dialog.showMessageBox(options, owner)).response;
      }),
      showError: (title, content) => dialog.showErrorBox(title, content).pipe(Effect.ignore),
      showApp: desktopWindow.activate.pipe(Effect.ignore),
      showRunningWork: desktopWindow
        .dispatchMenuAction(OPEN_RUNNING_WORK_MENU_ACTION)
        .pipe(Effect.ignore),
    });
  }),
);
