import * as Electron from "electron";
import { getLocale, msg } from "gt-i18n";

import { escapeHtml, renderHtml } from "../DesktopHtml.ts";
import { m } from "../i18n/messages.ts";
import { isWaylandSession } from "../snapShot/snapShot.ts";
import template from "./recordingSign.html?raw";

const WIDTH = 384;
const HEIGHT = 48;
const PAUSE_URL = "https://pause.invalid/";
const STOP_URL = "https://stop.invalid/";
/** The same key that stops an agent at the computer. */
const STOP_SHORTCUT = "Control+Shift+Escape";

export type RecordingAction = "pause" | "resume" | "stop";

/** On the screen and in the menu bar for as long as Fox writes down what the person does. */
export class RecordingSign {
  private window: Electron.BrowserWindow | undefined;
  private tray: Electron.Tray | undefined;
  private hasShortcut = false;
  private readonly platform: NodeJS.Platform;

  constructor(platform: NodeJS.Platform) {
    this.platform = platform;
  }

  hide() {
    if (this.hasShortcut) Electron.globalShortcut.unregister(STOP_SHORTCUT);
    this.hasShortcut = false;
    this.window?.destroy();
    this.window = undefined;
    this.tray?.destroy();
    this.tray = undefined;
  }

  async show(onAction: (action: RecordingAction) => void) {
    this.hide();
    this.hasShortcut =
      !isWaylandSession(this.platform, process.env) &&
      Electron.globalShortcut.register(STOP_SHORTCUT, () => onAction("stop"));
    const area = Electron.screen.getPrimaryDisplay().workArea;
    const window = new Electron.BrowserWindow({
      x: Math.round(area.x + (area.width - WIDTH) / 2),
      y: area.y + 8,
      width: WIDTH,
      height: HEIGHT,
      show: false,
      frame: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      focusable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      title: m(msg("Fox is recording")),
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
      if (event.url === STOP_URL) onAction("stop");
      if (event.url === PAUSE_URL) onAction(this.isPaused ? "resume" : "pause");
    });
    this.tray = new Electron.Tray(Electron.nativeImage.createEmpty());
    this.onAction = onAction;
    await this.setPaused(false);
    if (window.isDestroyed()) throw new Error("The sign was closed before it was shown.");
    window.showInactive();
  }

  private isPaused = false;
  private onAction: (action: RecordingAction) => void = () => {};

  async setPaused(paused: boolean) {
    this.isPaused = paused;
    const heading = paused ? m(msg("Recording is paused")) : m(msg("Fox is recording"));
    const pause = paused ? m(msg("Resume")) : m(msg("Pause"));
    const stop = m(msg("Stop"));
    this.tray?.setTitle(paused ? `\u275A\u275A ${heading}` : `\u25CF ${heading}`);
    this.tray?.setToolTip(heading);
    this.tray?.setContextMenu(
      Electron.Menu.buildFromTemplate([
        { label: pause, click: () => this.onAction(paused ? "resume" : "pause") },
        { label: stop, click: () => this.onAction("stop") },
      ]),
    );
    const html = renderHtml(template, {
      locale: escapeHtml(getLocale()),
      title: escapeHtml(heading),
      paused: String(paused),
      heading: escapeHtml(heading),
      pause: escapeHtml(pause),
      pauseUrl: PAUSE_URL,
      stop: escapeHtml(stop),
      stopUrl: STOP_URL,
    });
    await this.window?.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  }
}
