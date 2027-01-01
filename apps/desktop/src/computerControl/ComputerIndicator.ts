import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Electron from "electron";
import { getLocale, msg } from "gt-i18n";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { resolveHelperPath } from "../app/DesktopHelperPath.ts";
import * as DesktopLifecycle from "../app/DesktopLifecycle.ts";
import { escapeHtml, renderHtml } from "../DesktopHtml.ts";
import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { m } from "../i18n/messages.ts";
import { MAC_PERMISSION_SETTINGS_URLS, type MacPermission } from "../permissions/MacPermission.ts";
import * as MacPermissions from "../permissions/MacPermissions.ts";
import {
  isKdeCaptureSession,
  KDE_CAPTURE_EXECUTABLE,
  KdeCaptureSetup,
} from "../snapShot/KdeSnapShot.ts";
import { isWaylandSession } from "../snapShot/snapShot.ts";
import indicatorTemplate from "./computerIndicator.html?raw";
import * as ApprovalSecrets from "./ApprovalSecrets.ts";
import * as ComputerApproval from "./ComputerApproval.ts";
import * as DesktopComputerHost from "./DesktopComputerHost.ts";
import { helpWithMacPermission } from "./MacPermissionHelp.ts";
import { RecordingSign } from "./RecordingSign.ts";

const WIDTH = 460;
const HEIGHT = 88;
const STOP_URL = "https://stop.invalid/";
const STOP_SHORTCUT = "Control+Shift+Escape";

/** The Linux helper finds the window by this title, because only KWin can keep it above others. */
const INDICATOR_WINDOW_TITLE = "Fox computer control";

/** Always on top, never focused, so it does not take the keyboard from the user or the agent. */
class ComputerIndicator {
  private window: Electron.BrowserWindow | undefined;
  private hasShortcut = false;
  private heading = "";
  private readonly platform: NodeJS.Platform;

  constructor(platform: NodeJS.Platform) {
    this.platform = platform;
  }

  hide() {
    if (this.hasShortcut) Electron.globalShortcut.unregister(STOP_SHORTCUT);
    this.hasShortcut = false;
    this.window?.destroy();
    this.window = undefined;
  }

  nameApp(app: string) {
    this.heading = m(msg`Fox is controlling ${{ app: app.slice(0, 60) }}`);
    this.write(this.heading);
  }

  setPaused(paused: boolean) {
    this.write(paused ? m(msg("Paused while you use the pointer")) : this.heading);
  }

  private write(heading: string) {
    void this.window?.webContents
      .executeJavaScript(
        `document.getElementById("heading").textContent = ${JSON.stringify(heading)}; undefined`,
      )
      .catch(() => undefined);
  }

  async show(threadTitle: string, onStop: () => void, superAgent: boolean) {
    this.hide();
    // On Wayland, Electron reports success for shortcuts that never fire.
    this.hasShortcut =
      !isWaylandSession(this.platform, process.env) &&
      Electron.globalShortcut.register(STOP_SHORTCUT, onStop);
    const area = Electron.screen.getPrimaryDisplay().workArea;
    const window = new Electron.BrowserWindow({
      x: Math.round(area.x + (area.width - WIDTH) / 2),
      y: area.y + 8,
      width: WIDTH,
      height: superAgent ? HEIGHT + 20 : HEIGHT,
      show: false,
      frame: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      focusable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      title: INDICATOR_WINDOW_TITLE,
      ...(this.platform === "darwin" ? { type: "panel" } : {}),
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    this.window = window;
    window.setAlwaysOnTop(true, "screen-saver");
    if (this.platform === "darwin")
      window.setVisibleOnAllWorkspaces(true, {
        visibleOnFullScreen: true,
        skipTransformProcessType: true,
      });
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event) => {
      event.preventDefault();
      if (event.url === STOP_URL) onStop();
    });
    this.heading = m(msg("Fox is controlling this computer"));
    const html = renderHtml(indicatorTemplate, {
      locale: escapeHtml(getLocale()),
      title: INDICATOR_WINDOW_TITLE,
      heading: escapeHtml(this.heading),
      thread: escapeHtml(threadTitle),
      mode: superAgent ? escapeHtml(m(msg("Super agent mode is on"))) : "",
      details: escapeHtml(
        this.hasShortcut
          ? m(msg("To stop it, click Stop or press Ctrl+Shift+Esc."))
          : m(msg("To stop it, click Stop.")),
      ),
      stop: escapeHtml(m(msg("Stop"))),
      stopUrl: STOP_URL,
    });
    await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    if (window.isDestroyed()) throw new Error("The indicator was closed before it was shown.");
    window.showInactive();
  }
}

class ComputerIndicatorError extends Schema.TaggedError<ComputerIndicatorError>()(
  "ComputerIndicatorError",
  { cause: Schema.Defect() },
) {}

const attempt = (run: () => Promise<unknown>) =>
  Effect.tryPromise({ try: run, catch: (cause) => new ComputerIndicatorError({ cause }) }).pipe(
    Effect.asVoid,
  );

export const layer = Layer.effect(
  DesktopComputerHost.DesktopComputerHost,
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const permissions = yield* MacPermissions.MacPermissions;
    const { path } = environment;
    const indicator = new ComputerIndicator(environment.platform);
    const sign = new RecordingSign(environment.platform);
    const dialog = yield* ElectronDialog.ElectronDialog;
    const windows = yield* ElectronWindow.ElectronWindow;

    const confirm = Effect.fnUntraced(function* (question: {
      readonly type: "question" | "warning";
      readonly message: string;
      readonly detail: string;
      readonly yes: string;
    }) {
      const window = yield* windows.currentMainOrFirst;
      if (Option.isSome(window)) yield* windows.reveal(window.value);
      const { response } = yield* dialog.showMessageBox(
        {
          type: question.type,
          message: question.message,
          detail: question.detail,
          buttons: [question.yes, m(msg("Cancel"))],
          defaultId: 1,
          cancelId: 1,
        },
        Option.getOrUndefined(window),
      );
      return response === 0;
    });
    const helper =
      environment.platform === "darwin"
        ? yield* resolveHelperPath("computer-control", "t3-computer-control")
        : Option.none<string>();
    const mac = {
      secrets: Option.isSome(helper) ? yield* ApprovalSecrets.make(helper.value) : undefined,
      // macOS shows it after the name of the program that asks.
      reason: Effect.sync(() => m(msg("turn on Super agent mode in Fox"))),
    };
    const endsWithFox = (untilQuit: boolean) =>
      untilQuit
        ? ["", m(msg("When Fox closes, this turns off. Fox asks you again the next time."))]
        : [];
    const warnStillKept = Effect.suspend(() =>
      dialog.showMessageBox({
        type: "warning",
        message: m(msg("It is off now, but it may come back when Fox restarts")),
        detail: m(
          msg("Fox could not delete your saved permission. Restart Fox and turn it off again."),
        ),
        buttons: [m(msg("OK"))],
      }),
    ).pipe(
      Effect.catch((error) => Effect.logWarning("Could not show the warning", error)),
      Effect.asVoid,
    );
    // Suspended, so each question is in the language of the moment it is asked.
    const confirmComputerControl = (untilQuit: boolean) =>
      confirm({
        type: "question",
        message: m(msg("Let agents control this computer?")),
        detail: [
          m(
            msg(
              "Agents in chats with Full access will see this screen and use its apps without asking for each step. You can stop them at any time.",
            ),
          ),
          ...endsWithFox(untilQuit),
        ].join("\n"),
        yes: m(msg("Turn on computer control")),
      });
    const confirmSuperAgent = (untilQuit: boolean) =>
      confirm({
        type: "warning",
        message: m(msg("Turn on Super agent mode?")),
        detail: [
          m(
            msg(
              "Every agent, in every chat and project, will do this without asking you, even where the agent's own settings say to ask:",
            ),
          ),
          `\u2022 ${m(msg("Run commands, and read, change and delete any of your files"))}`,
          `\u2022 ${m(msg("Use every app on this computer, also password fields, sign-in and keychain windows, permission requests, system settings, terminals and other computers you are connected to"))}`,
          `\u2022 ${m(msg("Sign in, buy, send and delete things in your name"))}`,
          "",
          m(
            msg(
              "Agents make mistakes, and text on a web page or in a file can mislead them into doing any of this.",
            ),
          ),
          "",
          m(
            msg(
              "Fox leaves what they type into apps out of its history. Text that an agent reads in an ordinary field later is kept. The agents' own programs, such as Claude Code and Codex, keep all of it in their history files, passwords too.",
            ),
          ),
          "",
          untilQuit
            ? m(
                msg(
                  "When Fox closes, this turns off. A program that an agent writes can click this question, because this system has no safe way to check that it is you.",
                ),
              )
            : m(
                msg(
                  "It stays on until you turn it off. Next, your Mac asks for Touch ID or your password, so that no program can turn it on for you.",
                ),
              ),
        ].join("\n"),
        yes: m(msg("Turn on Super agent mode")),
      });

    const openMacCard = Effect.fn("desktop.computerHost.openMacCard")(function* (
      permission: MacPermission,
    ) {
      if (yield* permissions.openCard(permission)) return;
      yield* attempt(() =>
        Electron.shell.openExternal(MAC_PERMISSION_SETTINGS_URLS[permission]),
      ).pipe(Effect.ignore);
    });

    const installKdeCapture = attempt(() =>
      new KdeCaptureSetup({
        bundle: environment.isPackaged
          ? path.join(environment.resourcesPath, "kde-capture", KDE_CAPTURE_EXECUTABLE)
          : path.join(
              environment.appRoot,
              "native/kde-snap-shot/target/release",
              KDE_CAPTURE_EXECUTABLE,
            ),
        dataHome: path.dirname(environment.linuxApplicationsDir),
      }).perform("install-kde-helper"),
    ).pipe(
      Effect.catch((error) => Effect.logWarning("Could not install the KDE capture helper", error)),
    );

    const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
    const restart = lifecycle
      .relaunch("computer control permission")
      .pipe(
        Effect.provide(yield* Effect.context<DesktopLifecycle.DesktopLifecycleRuntimeServices>()),
      );
    const helpOnMac = helpWithMacPermission({
      openCard: openMacCard,
      showInFinder: Effect.sync(() => {
        Electron.shell.showItemInFolder(path.resolve(Electron.app.getPath("exe"), "../../.."));
      }),
      restart,
    });

    const superAgentOffNote = path.join(environment.stateDir, "super-agent-off");
    return yield* DesktopComputerHost.makeWith({
      approval: yield* ComputerApproval.make(
        "computer-control",
        confirmComputerControl,
        warnStillKept,
        mac,
      ),
      superAgent: yield* ComputerApproval.make(
        "super-agent",
        confirmSuperAgent,
        warnStillKept,
        mac,
      ),
      superAgentOff: {
        note: fileSystem
          .writeFileString(superAgentOffNote, "")
          .pipe(
            Effect.catch((error) =>
              Effect.logWarning("Could not note that Super agent mode is off", error),
            ),
          ),
        noted: fileSystem.exists(superAgentOffNote).pipe(Effect.orElseSucceed(() => false)),
      },
      show: (title, onStop, superAgent) => attempt(() => indicator.show(title, onStop, superAgent)),
      nameApp: (app) => indicator.nameApp(app),
      setPaused: (paused) => indicator.setPaused(paused),
      hide: () => indicator.hide(),
      recording: {
        show: (onAction) => attempt(() => sign.show(onAction)),
        setPaused: (paused) => attempt(() => sign.setPaused(paused)),
        hide: () => sign.hide(),
      },
      helpWithPermission: (input) => {
        if (environment.platform === "darwin") return helpOnMac(input);
        return input.help === "ask" &&
          input.permission === "screen_recording" &&
          isKdeCaptureSession(process.env)
          ? installKdeCapture
          : Effect.void;
      },
    });
  }),
);
