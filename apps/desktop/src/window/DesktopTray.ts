import {
  ATTENTION_PANEL_CLOSE_ACTION,
  ATTENTION_PANEL_MENU_ACTION,
  type DesktopQuickTerminalState,
} from "@t3tools/contracts/ipc";
import { DEFAULT_CLIENT_SETTINGS, type SnapShotKeyChord } from "@t3tools/contracts/settings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import { msg } from "gt-i18n";

import * as Electron from "electron";

import * as DesktopAssets from "../app/DesktopAssets.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { makeComponentLogger } from "../app/DesktopObservability.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { m, onLocaleChange } from "../i18n/messages.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import {
  isWaylandSession,
  snapShotShortcutSystemConflict,
  snapShotShortcutRegistrationFailureMessage,
  toElectronAccelerator,
} from "../snapShot/snapShot.ts";
import { createAttentionTray } from "./attentionTray.ts";
import { holdBackgroundThrottlingOff } from "./backgroundThrottling.ts";
import { attentionTrayImage } from "./attentionTrayImage.ts";
import * as DesktopWindow from "./DesktopWindow.ts";
import { linuxTrayIconRegistered } from "./LinuxTrayHost.ts";

export class DesktopTray extends Context.Service<
  DesktopTray,
  {
    readonly initialize: Effect.Effect<void>;
    readonly configure: (
      keepRunning: boolean,
      attentionEnabled: boolean,
      shortcut: SnapShotKeyChord | null,
    ) => Effect.Effect<void>;
    readonly shortcutState: Effect.Effect<DesktopQuickTerminalState>;
    readonly configureShortcut: (
      shortcut: SnapShotKeyChord | null,
    ) => Effect.Effect<DesktopQuickTerminalState>;
    readonly setAttentionCount: (count: number) => Effect.Effect<void>;
  }
>()("@t3tools/desktop/window/DesktopTray") {}

const { logWarning } = makeComponentLogger("desktop-tray");

/** @public */
export const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const assets = yield* DesktopAssets.DesktopAssets;
  const state = yield* DesktopState.DesktopState;
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  const electronApp = yield* ElectronApp.ElectronApp;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const clientSettings = yield* DesktopClientSettings.DesktopClientSettings;
  const context = yield* Effect.context<never>();
  const runPromise = Effect.runPromiseWith(context);
  const configureMutex = yield* Semaphore.make(1);
  let tray: Electron.Tray | null = null;
  let attentionIcon: Electron.Tray | null = null;
  let accelerator: string | null = null;
  const mac = environment.platform === "darwin";
  const attentionSupported = mac || environment.platform === "linux";
  const shortcutSupported =
    attentionSupported && !isWaylandSession(environment.platform, process.env);
  let shortcutMessage: string | null = null;
  const setShortcut = (shortcut: SnapShotKeyChord | null) => {
    shortcutMessage = null;
    if (shortcut === null) {
      if (accelerator !== null) Electron.globalShortcut.unregister(accelerator);
      accelerator = null;
      return;
    }
    if (!shortcutSupported) return;
    const next = toElectronAccelerator(shortcut);
    if (next === accelerator) return;
    shortcutMessage = snapShotShortcutSystemConflict(shortcut);
    if (shortcutMessage !== null) return;
    try {
      if (next !== null && Electron.globalShortcut.register(next, toggleAttention)) {
        if (accelerator !== null) Electron.globalShortcut.unregister(accelerator);
        accelerator = next;
        return;
      }
    } catch {
      // Registration can fail when the OS owns this shortcut.
    }
    shortcutMessage = snapShotShortcutRegistrationFailureMessage(shortcut, environment.platform);
  };
  const shortcutState = Effect.sync(() => ({
    supported: shortcutSupported,
    registered: accelerator !== null,
    message: shortcutMessage,
  }));

  const toggleAttention = () => {
    void runPromise(
      desktopWindow
        .dispatchMenuAction(ATTENTION_PANEL_MENU_ACTION, { reveal: false })
        .pipe(
          Effect.catchCause((cause) => logWarning("failed to open the alert panel", { cause })),
        ),
    );
  };

  const activate = () => {
    void runPromise(
      desktopWindow.activate.pipe(
        Effect.catchCause((cause) => logWarning("failed to focus the desktop window", { cause })),
      ),
    );
  };

  const buildContextMenu = (attention: boolean) =>
    Electron.Menu.buildFromTemplate([
      ...(attention ? [{ label: m(msg("Alerts")), click: toggleAttention }] : []),
      { label: m(msg`Open ${{ appName: environment.displayName }}`), click: activate },
      { type: "separator" },
      {
        label: m(msg`Quit ${{ appName: environment.displayName }}`),
        click: () => {
          void runPromise(electronApp.quit);
        },
      },
    ]);

  const applyContextMenu = (target: Electron.Tray) =>
    target.setContextMenu(buildContextMenu(false));
  const attentionTray = createAttentionTray(() => {
    const icon = new Electron.Tray(attentionTrayImage(mac));
    try {
      icon.setToolTip(environment.displayName);
      icon.on("click", toggleAttention);
      if (mac) icon.on("right-click", () => icon.popUpContextMenu(buildContextMenu(true)));
      else icon.setContextMenu(buildContextMenu(true));
    } catch (error) {
      icon.destroy();
      throw error;
    }
    attentionIcon = icon;
    return {
      update: (count) => {
        if (mac) icon.setTitle(count === 0 ? "" : String(count));
        else icon.setImage(attentionTrayImage(false, count));
      },
      destroy: () => {
        attentionIcon = null;
        icon.destroy();
      },
    };
  });

  const unsubscribeLocaleChange = onLocaleChange(() => {
    try {
      if (tray !== null) applyContextMenu(tray);
      if (attentionIcon !== null && !mac) attentionIcon.setContextMenu(buildContextMenu(true));
    } catch (error) {
      void runPromise(logWarning("failed to refresh the tray menu for locale change", { error }));
    }
  });

  const destroyTray = Effect.sync(() => {
    const previous = tray;
    tray = null;
    previous?.destroy();
  });

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      unsubscribeLocaleChange();
      setShortcut(null);
      attentionTray.configure(false);
      if (mac) Electron.app.dock?.setBadge("");
    }).pipe(
      Effect.andThen(Ref.set(state.attentionPanelActive, false)),
      Effect.andThen(Ref.set(state.closeToTray, false)),
      Effect.andThen(destroyTray),
    ),
  );

  const applyEnabled = Effect.gen(function* () {
    if (environment.platform === "darwin") return;
    if (tray !== null) return yield* Ref.set(state.closeToTray, true);
    const iconPaths = yield* assets.iconPaths;
    // Tray icons need a real image; a missing or undecodable asset leaves the
    // feature off so window close keeps its normal quit behavior.
    const created = yield* Effect.sync(() => {
      if (environment.platform === "win32") {
        const icoPath = Option.getOrNull(iconPaths.ico);
        return icoPath === null ? null : new Electron.Tray(icoPath);
      }
      const pngPath = Option.getOrNull(iconPaths.png);
      if (pngPath === null) return null;
      const image = Electron.nativeImage.createFromPath(pngPath).resize({ width: 32, height: 32 });
      return image.isEmpty() ? null : new Electron.Tray(image);
    });
    if (created === null) {
      yield* Ref.set(state.closeToTray, false);
      yield* logWarning("no tray icon image is available; close to tray stays off");
      return;
    }
    tray = created;
    tray.setToolTip(environment.displayName);
    applyContextMenu(tray);
    tray.on("click", activate);
    yield* Ref.set(state.closeToTray, true);
  }).pipe(
    Effect.catchCause((cause) =>
      Ref.set(state.closeToTray, false).pipe(
        Effect.andThen(
          destroyTray.pipe(
            Effect.catchCause((cleanupCause) =>
              logWarning("failed to destroy the unfinished tray", { cause: cleanupCause }),
            ),
          ),
        ),
        Effect.andThen(logWarning("failed to configure the system tray", { cause })),
      ),
    ),
  );

  // Electron looks for a tray host only when it creates the icon, so an icon older than the host
  // never shows up there.
  const restoreIcon = Effect.gen(function* () {
    if (tray === null || (yield* linuxTrayIconRegistered)) return;
    yield* destroyTray;
    yield* applyEnabled;
  }).pipe(
    configureMutex.withPermits(1),
    Effect.catchCause((cause) =>
      Ref.set(state.closeToTray, false).pipe(
        Effect.andThen(logWarning("failed to restore the tray icon", { cause })),
      ),
    ),
    Effect.withSpan("desktop.tray.restoreIcon"),
  );
  yield* Ref.set(state.restoreTrayIcon, restoreIcon);

  const applyDisabled = Effect.gen(function* () {
    const wasClosingToTray = yield* Ref.get(state.closeToTray);
    yield* Ref.set(state.closeToTray, false);
    yield* destroyTray;
    if (!wasClosingToTray) return;
    const mainWindow = yield* electronWindow.currentMainOrFirst;
    if (
      Option.isSome(mainWindow) &&
      !mainWindow.value.isDestroyed() &&
      !mainWindow.value.isVisible()
    ) {
      yield* desktopWindow.activate.pipe(
        Effect.catchCause((cause) =>
          logWarning("failed to reveal the hidden desktop window", { cause }),
        ),
      );
    }
  });

  const configure = Effect.fn("desktop.tray.configure")(function* (
    keepRunning: boolean,
    attentionEnabled: boolean,
    shortcut: SnapShotKeyChord | null,
  ) {
    const enableAttention = attentionSupported && attentionEnabled;
    const wasEnabled = attentionIcon !== null;
    yield* Effect.sync(() => {
      attentionTray.configure(enableAttention);
      setShortcut(enableAttention ? shortcut : null);
    }).pipe(
      Effect.catchCause((cause) =>
        logWarning("failed to configure the alert icon or shortcut", { cause }),
      ),
    );
    const panelActive = attentionIcon !== null;
    yield* Ref.set(state.attentionPanelActive, panelActive);
    const main = yield* electronWindow.main;
    if (Option.isSome(main) && !main.value.isDestroyed() && environment.platform === "linux") {
      holdBackgroundThrottlingOff(
        main.value.webContents,
        "attention-panel",
        panelActive && (main.value.isMinimized() || !main.value.isVisible()),
      );
    }
    if (panelActive) {
      if (mac || keepRunning) {
        yield* destroyTray;
        yield* Ref.set(state.closeToTray, true);
      } else {
        yield* applyDisabled;
      }
      return;
    }
    if (wasEnabled) {
      yield* desktopWindow
        .dispatchMenuAction(ATTENTION_PANEL_CLOSE_ACTION, { reveal: false })
        .pipe(
          Effect.catchCause((cause) => logWarning("failed to close the alert panel", { cause })),
        );
    }
    if (keepRunning && !mac) yield* applyEnabled;
    else yield* applyDisabled;
  });

  return DesktopTray.of({
    initialize: clientSettings.get.pipe(
      Effect.flatMap((stored) => {
        const settings = Option.getOrElse(stored, () => DEFAULT_CLIENT_SETTINGS);
        return configureMutex.withPermits(1)(
          configure(
            settings.keepRunningInTray,
            settings.attentionPanelEnabled,
            settings.attentionPanelShortcut,
          ),
        );
      }),
      Effect.catch((error) =>
        logWarning("could not read client settings for the tray toggle", {
          message: error.message,
        }),
      ),
      Effect.withSpan("desktop.tray.initialize"),
    ),
    configure: Effect.fn("desktop.tray.configureSettings")(
      (keepRunning: boolean, enabled: boolean, shortcut: SnapShotKeyChord | null) =>
        configureMutex.withPermits(1)(configure(keepRunning, enabled, shortcut)),
    ),
    shortcutState,
    configureShortcut: Effect.fn("desktop.tray.configureShortcut")(
      (shortcut: SnapShotKeyChord | null) =>
        configureMutex.withPermits(1)(
          Effect.sync(() => setShortcut(attentionIcon === null ? null : shortcut)).pipe(
            Effect.andThen(shortcutState),
          ),
        ),
    ),
    setAttentionCount: Effect.fn("desktop.tray.setAttentionCount")((count: number) =>
      Effect.sync(() => {
        if (mac) Electron.app.dock?.setBadge(count === 0 ? "" : String(count));
        attentionTray.setCount(count);
      }).pipe(
        Effect.catchCause((cause) => logWarning("failed to update the alert count", { cause })),
      ),
    ),
  });
});

export const layer = Layer.effect(DesktopTray, make);
