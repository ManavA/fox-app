import { PreviewManager } from "../preview/Manager.ts";
import * as Cause from "effect/Cause";
import * as Config from "effect/Config";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";

import * as Mac from "effect/crypto/Mac";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as ElectronNotifications from "../electron/ElectronNotifications.ts";
import * as ElectronProtocol from "../electron/ElectronProtocol.ts";
import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import { installDesktopIpcHandlers } from "../ipc/DesktopIpcHandlers.ts";
import * as DesktopAppActivation from "./DesktopAppActivation.ts";
import * as DesktopAppIdentity from "./DesktopAppIdentity.ts";
import * as DesktopClerk from "./DesktopClerk.ts";
import * as DesktopCustomFrontend from "./DesktopCustomFrontend.ts";
import * as DesktopCliShim from "./DesktopCliShim.ts";
import * as DesktopCliCommand from "./DesktopCliCommand.ts";
import * as DesktopApplicationMenu from "../window/DesktopApplicationMenu.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import * as PreviewPasskeys from "../preview/Passkeys.ts";
import * as DesktopBackendManager from "../backend/DesktopBackendManager.ts";
import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import * as DesktopBackgroundService from "../backend/DesktopBackgroundService.ts";
import * as DesktopHomeOwner from "../backend/DesktopHomeOwner.ts";
import * as DesktopLocalEnvironmentAuth from "../backend/DesktopLocalEnvironmentAuth.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopLifecycle from "./DesktopLifecycle.ts";
import * as DesktopLinuxUrlHandler from "./DesktopLinuxUrlHandler.ts";
import * as DesktopObservability from "./DesktopObservability.ts";
import * as DesktopPreReadyPlatform from "./DesktopPreReadyPlatform.ts";
import * as DesktopShutdown from "./DesktopShutdown.ts";
import { readServiceActivity, withIdleServers } from "../backend/DesktopServerWork.ts";
import { replaceOutdatedService } from "../backend/DesktopServiceReplacement.ts";
import * as DesktopServerExposure from "../backend/DesktopServerExposure.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopShellEnvironment from "../shell/DesktopShellEnvironment.ts";
import * as OlderFoxNotice from "./OlderFoxNotice.ts";
import * as DesktopStartupRecovery from "./DesktopStartupRecovery.ts";
import * as DesktopState from "./DesktopState.ts";
import * as DesktopRemoteUpdates from "../updates/DesktopRemoteUpdates.ts";
import * as DesktopUpdates from "../updates/DesktopUpdates.ts";
import * as DesktopSnapShot from "../snapShot/DesktopSnapShot.ts";
import * as DesktopTray from "../window/DesktopTray.ts";
import * as QuickTerminal from "../window/QuickTerminal.ts";
import * as DesktopWslBackend from "../wsl/DesktopWslBackend.ts";
import * as DesktopWslEnvironment from "../wsl/DesktopWslEnvironment.ts";
import * as DesktopRendererHistory from "../telemetry/DesktopRendererHistory.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { msg } from "gt-i18n";
import { m } from "../i18n/messages.ts";

const DEFAULT_DESKTOP_BACKEND_PORT = 3773;
const MAX_TCP_PORT = 65_535;

const LinuxDesktopSessionConfig = Config.all({
  current: Config.String("XDG_CURRENT_DESKTOP").pipe(Config.option),
  session: Config.String("XDG_SESSION_DESKTOP").pipe(Config.option),
});

const makeDesktopRunId = SecureRandom.SecureRandom.pipe(
  Effect.flatMap((random) => random.uuidV4()),
  Effect.map((value) => value.replaceAll("-", "").slice(0, 12)),
);

export class DesktopBackendPortUnavailableError extends Schema.TaggedError<DesktopBackendPortUnavailableError>()(
  "DesktopBackendPortUnavailableError",
  {
    startPort: Schema.Int,
    maxPort: Schema.Int,
    hosts: Schema.Array(Schema.String),
  },
) {
  override get message(): string {
    return `No desktop backend port is available on hosts ${this.hosts.join(", ")} between ${this.startPort} and ${this.maxPort}.`;
  }
}

export class DesktopDevelopmentBackendPortRequiredError extends Schema.TaggedError<DesktopDevelopmentBackendPortRequiredError>()(
  "DesktopDevelopmentBackendPortRequiredError",
  {},
) {
  override get message(): string {
    return "T3CODE_PORT is required in desktop development.";
  }
}

const { logInfo: logBootstrapInfo, logWarning: logBootstrapWarning } =
  DesktopObservability.makeComponentLogger("desktop-bootstrap");

const { logInfo: logStartupInfo, logError: logStartupError } =
  DesktopObservability.makeComponentLogger("desktop-startup");

/** `usualPort` is the one that paired devices know. */
export const resolveDesktopBackendPort = Effect.fn("resolveDesktopBackendPort")(function* (
  configuredPort: Option.Option<number>,
  usualPort?: number,
) {
  if (Option.isSome(configuredPort)) {
    return {
      port: configuredPort.value,
      selectedByScan: false,
    } as const;
  }

  if (usualPort !== undefined) {
    // A Fox that just closed can hold it for a moment.
    for (let attempt = 0; attempt < 8; attempt += 1) {
      if (yield* DesktopServerExposure.isBackendPortFree(usualPort))
        return { port: usualPort, selectedByScan: false } as const;
      yield* Effect.sleep("250 millis");
    }
  }
  for (let port = DEFAULT_DESKTOP_BACKEND_PORT; port <= MAX_TCP_PORT; port += 1) {
    if (yield* DesktopServerExposure.isBackendPortFree(port)) {
      return {
        port,
        selectedByScan: true,
      } as const;
    }
  }

  return yield* new DesktopBackendPortUnavailableError({
    startPort: DEFAULT_DESKTOP_BACKEND_PORT,
    maxPort: MAX_TCP_PORT,
    hosts: DesktopServerExposure.DESKTOP_BACKEND_PORT_PROBE_HOSTS,
  });
});

/**
 * The port of this start. `save` makes it the one to come back to. An install that had a server
 * before this was saved used the first port, so its phones know that one.
 */
export const chooseBackendPort = Effect.fn("chooseBackendPort")(function* (input: {
  readonly configured: Option.Option<number>;
  /** Of the background service that already runs. */
  readonly service: Option.Option<number>;
  readonly saved: number | undefined;
  readonly hadServer: boolean;
}) {
  const usual =
    input.saved ??
    Option.getOrUndefined(input.service) ??
    (input.hadServer ? DEFAULT_DESKTOP_BACKEND_PORT : undefined);
  const selection = Option.isSome(input.service)
    ? { port: input.service.value, selectedByScan: false }
    : yield* resolveDesktopBackendPort(input.configured, usual);
  const chosen = Option.isNone(input.configured);
  const moved = chosen && usual !== undefined && selection.port !== usual;
  return {
    ...selection,
    save: chosen && !moved && input.saved === undefined,
    ...(moved ? { usualPort: usual, heldByService: Option.isSome(input.service) } : {}),
  };
});

const handleFatalStartupError = Effect.fn("desktop.startup.handleFatalStartupError")(function* (
  stage: string,
  error: unknown,
): Effect.fn.Return<
  void,
  never,
  | DesktopShutdown.DesktopShutdown
  | DesktopState.DesktopState
  | ElectronApp.ElectronApp
  | ElectronDialog.ElectronDialog
> {
  const shutdown = yield* DesktopShutdown.DesktopShutdown;
  const state = yield* DesktopState.DesktopState;
  const electronApp = yield* ElectronApp.ElectronApp;
  const electronDialog = yield* ElectronDialog.ElectronDialog;
  const message = error instanceof Error ? error.message : String(error);
  const detail =
    error instanceof Error && typeof error.stack === "string" ? `\n${error.stack}` : "";
  yield* logStartupError("fatal startup error", {
    stage,
    message,
    ...(detail.length > 0 ? { detail } : {}),
  });
  const wasQuitting = yield* Ref.getAndSet(state.quitting, true);
  if (!wasQuitting) {
    yield* electronDialog.showErrorBox(
      m(msg("Fox failed to start")),
      `Stage: ${stage}\n${message}${detail}`,
    );
  }
  yield* shutdown.request;
  yield* electronApp.quit;
});

const fatalStartupCause = <E>(stage: string, cause: Cause.Cause<E>) =>
  handleFatalStartupError(stage, Cause.pretty(cause)).pipe(Effect.andThen(Effect.failCause(cause)));

const stopAllPoolInstances = Effect.fn("desktop.app.stopAllPoolInstances")(
  function* (): Effect.fn.Return<void, never, DesktopBackendPool.DesktopBackendPool> {
    const pool = yield* DesktopBackendPool.DesktopBackendPool;
    const instances = yield* pool.list;
    yield* Effect.forEach(
      instances,
      (instance) => instance.stop({ timeout: DesktopBackendManager.BACKEND_QUIT_STOP_TIMEOUT }),
      { concurrency: "unbounded" },
    );
  },
);

// Spawns the local backend as soon as the protocol, IPC, and legacy storage that every window needs exist.
/**
 * The server reads T3CODE_FEATURE_FLAGS once at start, from the value cached at the last
 * discovery. When the login shell now sets different flags, restart it so they apply.
 */
const restartOnFeatureFlagChange = Effect.fn("desktop.restartOnFeatureFlagChange")(function* (
  backend: DesktopBackendManager.DesktopBackendInstance,
) {
  const state = yield* DesktopState.DesktopState;
  const shellEnvironment = yield* DesktopShellEnvironment.DesktopShellEnvironment;
  const { joined } = yield* DesktopBackgroundService.DesktopBackgroundService;
  let startedWith = (yield* HostProcess.Environment).T3CODE_FEATURE_FLAGS;
  // A fallback can change flags before the login shell settles the telemetry preference.
  yield* shellEnvironment.updates.pipe(
    Stream.runForEach(
      Effect.fnUntraced(function* (snapshot) {
        const flags = snapshot.environment.T3CODE_FEATURE_FLAGS ?? undefined;
        if (flags === startedWith || (yield* Ref.get(state.quitting)) || (yield* Ref.get(joined)))
          return;
        startedWith = flags;
        yield* logBootstrapInfo("restarting backend for changed T3CODE_FEATURE_FLAGS");
        yield* backend.stop();
        yield* backend.start;
      }),
    ),
  );
});

const serviceActivityContext = Effect.context<
  | DesktopBackendPool.DesktopBackendPool
  | DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth
  | HttpClient.HttpClient
  | Mac.Mac
  | SecureRandom.SecureRandom
>();

const startLocalBackend = Effect.gen(function* () {
  const state = yield* DesktopState.DesktopState;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const desktopSettings = yield* DesktopAppSettings.DesktopAppSettings;
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  yield* logBootstrapInfo("bootstrap start");

  const settings = yield* desktopSettings.get;
  const electronProtocol = yield* ElectronProtocol.ElectronProtocol;
  const frontend = yield* DesktopCustomFrontend.DesktopCustomFrontend;
  yield* electronProtocol.registerDesktopProtocol({
    custom: frontend.current,
    scheme: ElectronProtocol.getDesktopScheme(environment.isDevelopment),
    ...(environment.isDevelopment
      ? { targetOrigin: Option.getOrThrow(environment.devServerUrl) }
      : { assetDirectory: environment.clientAssetsDir }),
    clerkFrontendApiHostname: DesktopClerk.desktopClerkFrontendApiHostname,
  });
  yield* installDesktopIpcHandlers();
  yield* logBootstrapInfo("bootstrap ipc handlers registered");
  if (!settings.localEnvironmentEnabled) {
    yield* logBootstrapInfo("bootstrap skipping local environment (disabled in settings)");
    return false;
  }

  const primaryBackend = yield* (yield* DesktopBackendPool.DesktopBackendPool).primary;
  const serverExposure = yield* DesktopServerExposure.DesktopServerExposure;

  if (environment.isDevelopment && Option.isNone(environment.configuredBackendPort)) {
    return yield* new DesktopDevelopmentBackendPortRequiredError();
  }

  yield* DesktopBackendPool.recoverLocalBackend;
  // The backend configuration falls back to Windows, and so to this home, when WSL is unavailable.
  const wslOwnsHome =
    settings.wslOnly &&
    settings.wslBackendEnabled &&
    (yield* (yield* DesktopWslEnvironment.DesktopWslEnvironment).isAvailable);
  const backgroundService = yield* DesktopBackgroundService.DesktopBackgroundService;
  const runningService = yield* backgroundService.running;
  // A backend started while another server holds this home's lock can only exit with code 78.
  if (
    !wslOwnsHome &&
    Option.isNone(runningService) &&
    !(yield* DesktopHomeOwner.awaitHomeAvailable())
  ) {
    const owner = yield* DesktopHomeOwner.readLiveHomeOwner();
    yield* logBootstrapWarning("bootstrap found another server owning the Fox home", {
      owner: Option.getOrNull(owner),
    });
    yield* (yield* DesktopApplicationMenu.DesktopApplicationMenu).applySavedLanguage;
    const dialog = yield* ElectronDialog.ElectronDialog;
    if (Option.isSome(owner) && owner.value.serviceManaged) {
      const { response } = yield* dialog.showMessageBox(DesktopHomeOwner.serviceOwnedHomePrompt());
      if (response === DesktopHomeOwner.TURN_OFF_LOCAL_ENVIRONMENT_RESPONSE) {
        // bootstrap reads the setting again and opens the window without a local backend.
        yield* desktopSettings.setLocalEnvironmentEnabled(false);
        yield* logBootstrapInfo("bootstrap turned off local environment for the running service");
        return false;
      }
    } else {
      yield* dialog.showErrorBox(
        m(msg("This Fox data folder is unavailable")),
        DesktopHomeOwner.homeOwnedMessage(owner, environment.baseDir),
      );
    }
    yield* (yield* ElectronApp.ElectronApp).quit;
    return false;
  }

  const fileSystem = yield* FileSystem.FileSystem;
  const backendPortSelection = yield* chooseBackendPort({
    configured: environment.configuredBackendPort,
    service: Option.map(runningService, ({ port }) => port),
    saved: settings.usualPort,
    hadServer: yield* fileSystem
      .exists(`${environment.stateDir}/statev2.sqlite`)
      .pipe(Effect.orElseSucceed(() => false)),
  });
  const backendPort = backendPortSelection.port;
  yield* logBootstrapInfo(
    backendPortSelection.selectedByScan
      ? "selected backend port via sequential scan"
      : "using configured backend port",
    {
      port: backendPort,
      ...(backendPortSelection.selectedByScan ? { startPort: DEFAULT_DESKTOP_BACKEND_PORT } : {}),
    },
  );

  if (settings.serverExposureMode !== environment.defaultDesktopSettings.serverExposureMode) {
    yield* logBootstrapInfo("bootstrap restoring persisted server exposure mode", {
      mode: settings.serverExposureMode,
    });
  }
  if (backendPortSelection.save) {
    yield* desktopSettings.setUsualPort(backendPort).pipe(
      Effect.catch((error) =>
        logBootstrapWarning("could not keep the backend port for the next start", {
          error: error.message,
        }),
      ),
    );
  }
  const serverExposureState = yield* serverExposure.configureFromSettings({
    port: backendPort,
    usualPort: backendPortSelection.usualPort,
    heldByService: backendPortSelection.heldByService,
  });
  yield* Effect.forkScoped(serverExposure.closeLeftoverServe);
  const backendConfig = yield* serverExposure.backendConfig;
  yield* logBootstrapInfo("bootstrap resolved backend endpoint", {
    baseUrl: backendConfig.httpBaseUrl.href,
  });
  if (serverExposureState.endpointUrl) {
    yield* logBootstrapInfo("bootstrap enabled network access", {
      endpointUrl: serverExposureState.endpointUrl,
    });
  }

  if (yield* Ref.get(state.quitting)) {
    return false;
  }
  if (settings.wslOnly === true && settings.wslBackendEnabled === true) {
    yield* desktopWindow.showConnectingSplash;
  }
  yield* primaryBackend.start;
  yield* logBootstrapInfo("bootstrap backend start requested");
  yield* Effect.forkScoped(
    (yield* Ref.get(backgroundService.joined))
      ? replaceOutdatedService
      : restartOnFeatureFlagChange(primaryBackend),
  );
  if (backgroundService.supported) {
    const pool = yield* DesktopBackendPool.DesktopBackendPool;
    const activityContext = yield* serviceActivityContext;
    const activity = readServiceActivity.pipe(Effect.provideContext(activityContext));
    const primary = yield* pool.primary;
    const whileIdle = (operation: Effect.Effect<void>) =>
      withIdleServers([primary], operation).pipe(
        Effect.provideContext(activityContext),
        Effect.asVoid,
      );
    const handoffs = {
      toService: whileIdle(pool.handoffPrimary),
      toApp: whileIdle(pool.reclaimPrimary),
    };
    yield* Effect.forkScoped(
      Effect.gen(function* () {
        while (!(yield* Ref.get(state.quitting))) {
          yield* backgroundService.handoffWhenIdle(activity, handoffs);
          yield* Effect.sleep("2 seconds");
        }
      }),
    );
  }
  // The renderer asks for this token first; minting it at readiness saves a round trip.
  yield* Effect.forkScoped(
    (yield* DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth).getBearerToken.pipe(
      Effect.ignore,
    ),
  );
  return true;
}).pipe(Effect.withSpan("desktop.startLocalBackend"));

const bootstrap = Effect.fn("desktop.bootstrap")(function* (backendStarted: boolean) {
  const state = yield* DesktopState.DesktopState;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const desktopSettings = yield* DesktopAppSettings.DesktopAppSettings;
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  const snapShot = yield* DesktopSnapShot.DesktopSnapShot;
  const tray = yield* DesktopTray.DesktopTray;
  const appActivation = yield* DesktopAppActivation.DesktopAppActivation;
  const settings = yield* desktopSettings.get;
  if (settings.localEnvironmentEnabled && (!backendStarted || (yield* Ref.get(state.quitting)))) {
    return;
  }

  // Register capture shortcuts and tray concurrently so window creation does not wait on OS APIs.
  const snapShotInitFiber = yield* Effect.forkScoped(snapShot.initialize, {
    startImmediately: true,
  });
  const startAppActivation = Fiber.join(snapShotInitFiber).pipe(
    Effect.andThen(appActivation.start),
    Effect.tap(() => logBootstrapInfo("desktop app control socket ready")),
    Effect.catch((error) => logStartupError("desktop app control socket unavailable", { error })),
  );
  yield* Effect.forkScoped(tray.initialize, {
    startImmediately: true,
  });
  yield* Effect.forkScoped((yield* QuickTerminal.QuickTerminal).initialize, {
    startImmediately: true,
  });
  // Only the user's own login shell PATH shows every t3 a new terminal runs; a fresh install has
  // no cached one. Without it, the command is left to Settings.
  const installCli = (yield* DesktopCliCommand.DesktopCliCommand).installOnFirstLaunch;
  yield* Effect.forkScoped(
    (yield* DesktopShellEnvironment.DesktopShellEnvironment).awaitUserShellDiscovery.pipe(
      Effect.flatMap((found) =>
        found || environment.platform === "win32"
          ? installCli
          : logBootstrapInfo("skipped installing the fox-app command without the shell PATH"),
      ),
    ),
  );

  if (!settings.localEnvironmentEnabled) {
    // The backend config refreshes the launcher when the local environment runs; an update may move the app.
    yield* DesktopCliShim.install;
    if (!(yield* Ref.get(state.quitting))) {
      yield* desktopWindow.createMainIfBackendReady;
    }
    // `fox-app <dir>` still reaches the renderer, which opens it on this machine's connected service.
    yield* startAppActivation;
    return;
  }

  const primaryBackend = yield* (yield* DesktopBackendPool.DesktopBackendPool).primary;
  const config = yield* primaryBackend.currentConfig;
  if (
    !environment.isDevelopment &&
    Option.isSome(config) &&
    Option.isNone(config.value.preflightFailure)
  ) {
    yield* desktopWindow.ensureMain;
  }
  yield* startAppActivation;
  yield* Effect.forkScoped((yield* DesktopWslBackend.DesktopWslBackend).reconcile);
});

const startup = Effect.gen(function* () {
  const appIdentity = yield* DesktopAppIdentity.DesktopAppIdentity;
  const applicationMenu = yield* DesktopApplicationMenu.DesktopApplicationMenu;
  const electronApp = yield* ElectronApp.ElectronApp;
  const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
  const linuxUrlHandler = yield* DesktopLinuxUrlHandler.DesktopLinuxUrlHandler;
  const clerk = yield* DesktopClerk.DesktopClerk;
  const shellEnvironment = yield* DesktopShellEnvironment.DesktopShellEnvironment;
  const desktopSettings = yield* DesktopAppSettings.DesktopAppSettings;
  const preReadyElectronOptions = yield* DesktopPreReadyPlatform.DesktopPreReadyElectronOptions;
  const safeStorage = yield* ElectronSafeStorage.ElectronSafeStorage;
  const updates = yield* DesktopUpdates.DesktopUpdates;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const previewPasskeys = yield* PreviewPasskeys.PreviewPasskeys;
  const notifications = yield* ElectronNotifications.ElectronNotifications;

  yield* updates.noteStartup;
  yield* shellEnvironment.installIntoProcess;
  const hasCommandLinePasswordStore =
    preReadyElectronOptions.linuxPasswordStoreCommandLine !== null;
  const linuxElectronOptions =
    environment.platform === "linux" && !hasCommandLinePasswordStore
      ? DesktopPreReadyPlatform.resolveEarlyLinuxElectronOptionsFromProcess(
          yield* HostProcess.HomeDirectory,
        )
      : preReadyElectronOptions.linux;
  if (linuxElectronOptions !== null && !hasCommandLinePasswordStore) {
    if (
      linuxElectronOptions.passwordStore !== null ||
      preReadyElectronOptions.linux?.passwordStore !== null
    ) {
      yield* electronApp.removeCommandLineSwitch("password-store");
    }
    if (linuxElectronOptions.passwordStore !== null) {
      yield* electronApp.appendCommandLineSwitch(
        "password-store",
        linuxElectronOptions.passwordStore,
      );
    }
  }
  const userDataPath = yield* appIdentity.resolveUserDataPath;
  yield* electronApp.setPath("userData", userDataPath);
  yield* logStartupInfo("runtime logging configured", { logDir: environment.logDir });
  yield* desktopSettings.load;

  if (linuxElectronOptions !== null) {
    const xdgDesktop = yield* LinuxDesktopSessionConfig;
    yield* logStartupInfo("linux password store configured", {
      passwordStore: hasCommandLinePasswordStore
        ? "command-line"
        : (linuxElectronOptions.passwordStore ?? "electron-default"),
      xdgCurrentDesktop: Option.getOrNull(xdgDesktop.current),
      xdgSessionDesktop: Option.getOrNull(xdgDesktop.session),
    });
  }

  yield* appIdentity.configure;
  const backgroundService = yield* DesktopBackgroundService.DesktopBackgroundService;
  yield* lifecycle.register(
    updates.isInstallActive,
    backgroundService.confirmQuit(
      readServiceActivity.pipe(Effect.provideContext(yield* serviceActivityContext)),
    ),
    // The person's choice comes first: what goes on and what stops. Then the update installs.
    ({ beforeStop, afterStop }) =>
      updates.installOnQuit({
        beforeStop: beforeStop.pipe(Effect.andThen(backgroundService.prepareQuit)),
        afterStop: backgroundService.finishQuit.pipe(Effect.andThen(afterStop)),
      }),
  );
  const languageReady = yield* Deferred.make<void>();
  const lifecycleContext =
    yield* Effect.context<DesktopLifecycle.DesktopLifecycleRuntimeServices>();
  yield* clerk.configure({
    relaunch: (reason, execPath, reportFailure) =>
      lifecycle
        .relaunch(reason, { execPath, reportFailure })
        .pipe(Effect.provideContext(lifecycleContext)),
    awaitLanguageReady: Deferred.await(languageReady),
  });

  yield* electronApp.whenReady.pipe(
    Effect.withSpan("desktop.electron.whenReady"),
    Effect.catchCause((cause) => fatalStartupCause("whenReady", cause)),
  );
  yield* logStartupInfo("app ready");
  if (environment.platform === "linux") {
    const selectedBackend = yield* safeStorage.selectedStorageBackend;
    yield* logStartupInfo("safe storage ready", {
      backend: Option.getOrElse(selectedBackend, () => "unknown"),
    });
  }
  yield* appIdentity.configure;
  // Sets canInstallUpdates, which the backend bootstrap payload reads.
  yield* updates.setRecordingCheck((yield* PreviewManager).hasActiveRecording);
  yield* updates.configure;
  yield* DesktopRemoteUpdates.listen;
  const backendPool = yield* DesktopBackendPool.DesktopBackendPool;
  yield* DesktopStartupRecovery.listen(
    Effect.suspend(() => backendPool.primary.pipe(Effect.flatMap((primary) => primary.start))),
    Effect.suspend(() => backendPool.primary.pipe(Effect.flatMap((primary) => primary.stop()))),
  );
  yield* OlderFoxNotice.listen;
  // Resolve the saved frontend alongside the backend so the first window usually loads it.
  const frontendStarted = yield* Effect.forkScoped(
    (yield* DesktopCustomFrontend.DesktopCustomFrontend).start,
    { startImmediately: true },
  );
  const backendStarted = yield* startLocalBackend.pipe(
    Effect.catchCause((cause) => fatalStartupCause("bootstrap", cause)),
  );
  yield* previewPasskeys.configure;
  yield* notifications.configure;
  yield* Fiber.join(frontendStarted);
  yield* applicationMenu.configure.pipe(
    Effect.ensuring(Deferred.succeed(languageReady, undefined)),
  );
  // Portal identity is prepared pre-ready; MIME helpers must not gate the backend or window.
  yield* linuxUrlHandler.register.pipe(Effect.forkScoped);
  yield* bootstrap(backendStarted).pipe(
    Effect.catchCause((cause) => fatalStartupCause("bootstrap", cause)),
  );
  const readiness = yield* backendPool.primary;
  yield* Effect.gen(function* () {
    if (backendStarted) {
      yield* awaitStableBackend(readiness.snapshot).pipe(Effect.timeout("3 minutes"));
    }
    if (!(yield* Ref.get((yield* DesktopState.DesktopState).quitting)))
      yield* updates.markStartupHealthy;
  }).pipe(Effect.ignore, Effect.forkScoped);
}).pipe(Effect.withSpan("desktop.startup"));

type BackendReadiness = Pick<DesktopBackendManager.DesktopBackendSnapshot, "ready" | "activePid">;

/** A server that ends soon after it was ready is a failed start, not a good one. */
export const awaitStableBackend = Effect.fnUntraced(function* (
  snapshot: Effect.Effect<BackendReadiness>,
) {
  let readyFor = 0;
  let pid: number | undefined;
  while (readyFor < DesktopBackendManager.STABLE_RUN_MS) {
    yield* Effect.sleep("1 second");
    const { ready, activePid } = yield* snapshot;
    const same = ready && Option.getOrUndefined(activePid) === pid;
    readyFor = same ? readyFor + 1_000 : 0;
    pid = Option.getOrUndefined(activePid);
  }
});

const scopedProgram = Effect.scoped(
  Effect.gen(function* () {
    const runId = yield* makeDesktopRunId;
    yield* Effect.annotateLogsScoped({ scope: "desktop", runId });
    yield* Effect.annotateCurrentSpan({ scope: "desktop", runId });

    const shutdown = yield* DesktopShutdown.DesktopShutdown;
    const backgroundService = yield* DesktopBackgroundService.DesktopBackgroundService;
    const rendererHistory = yield* DesktopRendererHistory.DesktopRendererHistory;

    yield* Effect.addFinalizer(() =>
      // Quit can outrun layer finalizers; stop pooled backends here so they receive SIGTERM before OS teardown.
      backgroundService.prepareQuit.pipe(
        Effect.andThen(stopAllPoolInstances()),
        Effect.andThen(backgroundService.finishQuit),
        Effect.ensuring(rendererHistory.shutdown),
        Effect.ensuring(shutdown.markComplete),
        Effect.withSpan("desktop.app.shutdown"),
      ),
    );

    yield* startup;
    yield* shutdown.awaitRequest;
  }),
);

export const program = scopedProgram.pipe(Effect.withSpan("desktop.app"));
