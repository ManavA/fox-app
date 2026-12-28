import type {
  DesktopComputerSetup,
  DesktopComputerSetupAction,
} from "@t3tools/contracts/computerControl";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Random from "effect/Random";
import * as Schema from "effect/Schema";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Electron from "electron";
import { getLocale, msg } from "gt-i18n";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { escapeHtml, renderHtml } from "../DesktopHtml.ts";
import { m } from "../i18n/messages.ts";
import { findReplaced, isSameReplaced, moveReplacing } from "./MoveToApplications.ts";
import testWindowTemplate from "./computerTestWindow.html?raw";

const SETTINGS_URLS = {
  "open-microphone-settings":
    "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
  "open-notification-settings":
    "x-apple.systempreferences:com.apple.Notifications-Settings.extension",
};
/** Long enough to read and answer the question that macOS shows with the first notification. */
const NOTIFICATION_WAIT = "60 seconds";
/** The helper reads only a window whose title begins like this. */
const TEST_WINDOW_TITLE = "Fox test ";
/** Where Electron moves the app. */
const APPLICATIONS = "/Applications";

export const appBundlePath = (executable: string) =>
  /^(.+\.app)\/Contents\/MacOS\/[^/]+$/.exec(executable)?.[1];

export const foxLocation = (input: {
  readonly bundle: string;
  readonly inApplications: boolean;
  readonly writable: boolean;
}): DesktopComputerSetup["location"] => {
  if (input.inApplications) return "applications";
  if (input.bundle.includes("/AppTranslocation/")) return "temporary";
  // An external drive is mounted there too, but can be written to.
  if (input.bundle.startsWith("/Volumes/") && !input.writable) return "disk-image";
  return /^\/Users\/[^/]+\/Downloads\//.test(input.bundle) ? "downloads" : "elsewhere";
};

export const otherCopies = (found: string, bundle: string) =>
  found
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.endsWith(".app") && line !== bundle);

export const isManaged = (enrollment: string) => /^MDM enrollment:\s*Yes/m.test(enrollment);

const output = Effect.fnUntraced(function* (command: string, args: ReadonlyArray<string>) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* spawner
    .string(
      ChildProcess.make(command, [...args], {
        stdin: "ignore",
        stderr: "ignore",
        forceKillAfter: "1 second",
      }),
    )
    .pipe(
      Effect.timeout("4 seconds"),
      Effect.orElseSucceed(() => ""),
    );
});

type Computer = Omit<DesktopComputerSetup, "microphone">;
/** What the page shows now. */
let macComputer: Computer | undefined;
let lookAgain = false;

const readReplaced = Effect.fnUntraced(function* (bundle: string) {
  const processes = yield* output("/bin/ps", ["-axww", "-o", "comm="]);
  return yield* findReplaced({ bundle, applications: APPLICATIONS, processes });
});

/** The setup reads the microphone again and again, but looks for copies only when asked to. */
const readMacComputer = Effect.gen(function* () {
  if (macComputer !== undefined && !lookAgain) return macComputer;
  lookAgain = false;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fileSystem = yield* FileSystem.FileSystem;
  const bundle = appBundlePath(Electron.app.getPath("exe"));
  const [copies, enrollment, writable] = yield* Effect.all(
    [
      output("/usr/bin/mdfind", [`kMDItemCFBundleIdentifier == '${environment.appUserModelId}'`]),
      output("/usr/bin/profiles", ["status", "-type", "enrollment"]),
      bundle === undefined
        ? Effect.succeed(true)
        : fileSystem.access(bundle, { writable: true }).pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          ),
    ],
    { concurrency: "unbounded" },
  );
  const location =
    bundle === undefined || !environment.isPackaged
      ? "elsewhere"
      : foxLocation({
          bundle,
          writable,
          inApplications: Electron.app.isInApplicationsFolder(),
        });
  macComputer = {
    location,
    replaces:
      bundle === undefined || location === "applications" ? null : yield* readReplaced(bundle),
    otherCopies: bundle === undefined ? [] : otherCopies(copies, bundle),
    managed: isManaged(enrollment),
  };
  return macComputer;
});

export const read = Effect.fn("desktop.computerSetup.read")(function* () {
  const { platform } = yield* DesktopEnvironment.DesktopEnvironment;
  if (platform !== "darwin") {
    return {
      location: "elsewhere",
      otherCopies: [],
      replaces: null,
      managed: false,
      microphone: "unknown",
    } satisfies DesktopComputerSetup;
  }
  return {
    ...(yield* readMacComputer),
    microphone: Electron.systemPreferences.getMediaAccessStatus("microphone"),
  } satisfies DesktopComputerSetup;
});

class ComputerSetupError extends Schema.TaggedError<ComputerSetupError>()("ComputerSetupError", {
  action: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `Setup action "${this.action}" failed.`;
  }
}

export const showTestNotification = Effect.callback<boolean>((resume) => {
  if (!Electron.Notification.isSupported()) return resume(Effect.succeed(false));
  const notification = new Electron.Notification({
    title: "Fox",
    body: m(msg("Notifications work. Fox tells you here when an agent needs you.")),
  });
  notification.once("show", () => resume(Effect.succeed(true)));
  notification.once("failed", () => resume(Effect.succeed(false)));
  notification.show();
}).pipe(Effect.timeoutOrElse({ duration: NOTIFICATION_WAIT, orElse: () => Effect.succeed(false) }));

let testWindow: Electron.BrowserWindow | undefined;

const closeTestWindow = () => {
  if (testWindow && !testWindow.isDestroyed()) testWindow.destroy();
  testWindow = undefined;
};

const showTestWindow = Effect.fnUntraced(function* () {
  closeTestWindow();
  const title = `${TEST_WINDOW_TITLE}${yield* Random.nextIntBetween(1_000, 9_999)}`;
  const owner = Electron.BrowserWindow.getFocusedWindow();
  const window = new Electron.BrowserWindow({
    title,
    width: 380,
    height: 150,
    ...(owner ? { x: owner.getBounds().x + 40, y: owner.getBounds().y + 80 } : {}),
    show: false,
    resizable: false,
    minimizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    autoHideMenuBar: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  testWindow = window;
  owner?.once("closed", closeTestWindow);
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  const html = renderHtml(testWindowTemplate, {
    locale: escapeHtml(getLocale()),
    title,
    explanation: escapeHtml(m(msg("Fox reads the title of this window and nothing else."))),
  });
  yield* Effect.tryPromise({
    try: () => window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`),
    catch: (cause) => new ComputerSetupError({ action: "show-test-window", cause }),
  });
  window.showInactive();
  return true;
});

const moveToApplications = Effect.fnUntraced(function* () {
  const bundle = appBundlePath(Electron.app.getPath("exe"));
  if (bundle === undefined || macComputer === undefined) return false;
  const replaced = yield* readReplaced(bundle);
  // The person agreed to what the page showed. Something else is there now, so show that first.
  if (!isSameReplaced(replaced, macComputer.replaces)) {
    macComputer = { ...macComputer, replaces: replaced };
    return false;
  }
  const attempt = <A>(run: () => A | Promise<A>) =>
    Effect.tryPromise({
      try: async () => await run(),
      catch: (cause) => new ComputerSetupError({ action: "move-to-applications", cause }),
    });
  return yield* moveReplacing({
    bundle,
    applications: APPLICATIONS,
    replaced,
    // Fox starts again from there. By now the place is empty, so whatever is found stays.
    move: attempt(() => Electron.app.moveToApplicationsFolder({ conflictHandler: () => false })),
    trash: (path) => attempt(() => Electron.shell.trashItem(path)),
  });
});

const perform = (action: DesktopComputerSetupAction) => {
  const attempt = (run: () => boolean | Promise<boolean>) =>
    Effect.tryPromise({
      try: async () => await run(),
      catch: (cause) => new ComputerSetupError({ action, cause }),
    });
  switch (action) {
    case "move-to-applications":
      return moveToApplications();
    case "look-again":
      return Effect.sync(() => {
        lookAgain = true;
        return true;
      });
    case "ask-microphone":
      return attempt(() => Electron.systemPreferences.askForMediaAccess("microphone"));
    case "open-microphone-settings":
    case "open-notification-settings":
      return attempt(async () => {
        await Electron.shell.openExternal(SETTINGS_URLS[action]);
        return true;
      });
    case "test-notification":
      return showTestNotification;
    case "show-test-window":
      return showTestWindow();
    case "close-test-window":
      return Effect.sync(() => {
        closeTestWindow();
        return true;
      });
  }
};

const MAC_ONLY: ReadonlySet<DesktopComputerSetupAction> = new Set([
  "look-again",
  "move-to-applications",
  "ask-microphone",
  "open-microphone-settings",
  "open-notification-settings",
]);

export const run = Effect.fn("desktop.computerSetup.run")(function* (
  action: DesktopComputerSetupAction,
) {
  const { platform } = yield* DesktopEnvironment.DesktopEnvironment;
  if (platform !== "darwin" && MAC_ONLY.has(action)) return false;
  return yield* perform(action).pipe(
    Effect.catch((error) =>
      Effect.logWarning("Could not finish a setup step", error).pipe(Effect.as(false)),
    ),
  );
});
