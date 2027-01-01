import { MacPermissionId, type MacPermissionStatus } from "@t3tools/contracts/computerControl";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Electron from "electron";
import { msg } from "gt-i18n";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { resolveHelperPath } from "../app/DesktopHelperPath.ts";
import { appBundlePath, showTestNotification } from "../computerControl/ComputerSetup.ts";
import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { m } from "../i18n/messages.ts";
import { MAC_PERMISSIONS_CHANGED_CHANNEL } from "../ipc/channels.ts";
import {
  listsNeedPlus,
  type MacPermissionState,
  type MacPermissionStates,
  macPermissionCardSetup,
  PERMISSION_CARD_OPEN_FILE,
  OPTIONAL_MAC_PERMISSIONS,
} from "./MacPermission.ts";

export class MacPermissions extends Context.Service<
  MacPermissions,
  {
    /** Null where the card does not exist. */
    readonly read: Effect.Effect<MacPermissionStatus | null>;
    /** Shows the one permission card, or moves it on to `start`. */
    readonly openCard: (start: MacPermissionId | null) => Effect.Effect<boolean>;
    readonly isCardOpen: Effect.Effect<boolean>;
    /** Goes on with a card that was open when Fox quit a moment ago, as macOS makes it do. */
    readonly resumeCard: Effect.Effect<void>;
  }
>()("@t3tools/desktop/permissions/MacPermissions") {}

/** The helper reads for the program that started it, so the answers are about Fox. */
const HelperAnswers = Schema.Struct({
  accessibility: Schema.Boolean,
  screen: Schema.Boolean,
  disk: Schema.Boolean,
  subject: Schema.NullOr(Schema.String),
});
const decodeAnswers = Schema.decodeUnknownEffect(Schema.fromJsonString(HelperAnswers));

const CardEvent = Schema.Union([
  Schema.Struct({
    event: Schema.Literal("read"),
    id: Schema.String,
    granted: Schema.Boolean,
  }),
  Schema.Struct({
    event: Schema.Literal("ask"),
    id: Schema.Literals(["notifications", "microphone"]),
  }),
  Schema.Struct({ event: Schema.Literal("restart") }),
  Schema.Struct({ event: Schema.Literal("focus"), id: MacPermissionId }),
  Schema.Struct({ event: Schema.Literal("anew"), id: MacPermissionId }),
  Schema.Struct({ event: Schema.Literal("end"), done: Schema.Boolean }),
]);
const decodeEvent = Schema.decodeUnknownEffect(Schema.fromJsonString(CardEvent));
const encodeLine = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

/** macOS says nothing about notifications, so Fox keeps what it learned from the last one. */
const NOTIFICATIONS_FILE = "notifications-allowed";
/** A later start of Fox must not open the card by itself. */
const RESUME_MS = 10 * 60_000;
/** Between two tries while the person looks for the switch. The first that works is seen. */
const TRY_AGAIN = "2 seconds";
const READ_AGAIN = "1 second";

/** The parts of Electron that the card needs. */
export interface MacPermissionPorts {
  /** Undefined where the card does not exist. */
  readonly bundle: string | undefined;
  readonly helper: Effect.Effect<string | undefined>;
  readonly about: Effect.Effect<{ readonly appId: string; readonly appName: string }>;
  readonly stateDir: string;
  readonly systemVersion: () => string;
  /** A PNG in base64. */
  readonly icon: () => string;
  readonly media: (kind: "screen" | "microphone") => MacPermissionState;
  readonly mayControl: () => boolean;
  readonly askMicrophone: Effect.Effect<void>;
  /** Asks for a permission of a list, so that macOS knows Fox there. This can show a question. */
  readonly askList: (id: MacPermissionId) => Effect.Effect<void>;
  /** Whether macOS showed it. */
  readonly notify: Effect.Effect<boolean>;
  readonly announce: (status: MacPermissionStatus) => void;
  /** Remembers the window that is open now, and brings it back when the card closes. */
  readonly returnTo: () => (done: boolean) => void;
  readonly restart: () => void;
  /** Whether System Settings may quit and open again. */
  readonly confirmAnew: Effect.Effect<boolean>;
}

interface Card {
  readonly send: (message: unknown) => void;
}

export const makeWith = Effect.fn("MacPermissions.makeWith")(function* (mac: MacPermissionPorts) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const owner = yield* Effect.scope;
  const opening = yield* Semaphore.make(1);
  const notificationsFile = path.join(mac.stateDir, NOTIFICATIONS_FILE);
  const openFile = path.join(mac.stateDir, PERMISSION_CARD_OPEN_FILE);
  const markOpen = (focus: MacPermissionId | null) =>
    Clock.currentTimeMillis.pipe(
      Effect.flatMap((now) =>
        fileSystem.writeFileString(openFile, focus === null ? String(now) : `${now} ${focus}`),
      ),
      Effect.ignore,
    );
  const unmarkOpen = fileSystem.remove(openFile, { force: true }).pipe(Effect.ignore);
  const { bundle, helper } = mac;
  let card: Card | undefined;
  let warned = false;

  const readStates = Effect.fnUntraced(function* (helperPath: string, app: string) {
    const answers = yield* spawner
      .string(ChildProcess.make(helperPath, ["--permissions"], { stdin: "ignore" }))
      .pipe(Effect.timeout("4 seconds"), Effect.flatMap(decodeAnswers), Effect.option);
    const { accessibility, screen, disk, subject } = Option.getOrElse(answers, () => ({
      accessibility: mac.mayControl(),
      screen: mac.media("screen") === "granted",
      disk: false,
      subject: null,
    }));
    if (subject !== null && !subject.startsWith(`${app}/`) && !warned) {
      warned = true;
      yield* Effect.logWarning("macOS counts Fox's permissions for another program", { subject });
    }
    const list = (granted: boolean): MacPermissionState => (granted ? "granted" : "unknown");
    return {
      accessibility: list(accessibility),
      notifications: list(
        yield* fileSystem.exists(notificationsFile).pipe(Effect.orElseSucceed(() => false)),
      ),
      "full-disk-access": list(disk),
      microphone: mac.media("microphone"),
      "screen-recording": list(screen),
    } satisfies MacPermissionStates;
  });

  const statusOf = (states: MacPermissionStates): MacPermissionStatus => ({
    permissions: (Object.keys(states) as MacPermissionId[]).map((id) => ({
      id,
      granted: states[id] === "granted",
      optional: OPTIONAL_MAC_PERMISSIONS.has(id),
    })),
    needsRestart: states["screen-recording"] === "granted" && mac.media("screen") !== "granted",
  });

  const announce = (states: MacPermissionStates) =>
    Effect.sync(() => mac.announce(statusOf(states)));

  const showCard = Effect.fnUntraced(function* (
    helperPath: string,
    app: string,
    start: MacPermissionId | null,
    focus?: MacPermissionId,
  ) {
    const comeBack = mac.returnTo();
    let selected = focus ?? start;
    let states: MacPermissionStates = yield* readStates(helperPath, app);
    const scope = yield* Scope.fork(owner);
    const input = yield* Queue.unbounded<string>();
    const send = (message: unknown) => Queue.offerUnsafe(input, `${encodeLine(message)}\n`);
    send(
      macPermissionCardSetup({
        subject: app,
        ...(yield* mac.about),
        icon: mac.icon(),
        systemVersion: mac.systemVersion(),
        states,
        start,
        focus,
      }),
    );
    const child = yield* spawner
      .spawn(
        ChildProcess.make(helperPath, ["--permission-card"], {
          stdin: Stream.encodeText(Stream.fromQueue(input)),
          stdout: "pipe",
          stderr: "inherit",
        }),
      )
      .pipe(
        Scope.provide(scope),
        Effect.onError(() => Scope.close(scope, Exit.void)),
      );
    const opened: Card = { send };
    card = opened;
    yield* markOpen(selected);

    const learn = Effect.fnUntraced(function* (id: MacPermissionId, state: MacPermissionState) {
      if (states[id] === state) return;
      states = { ...states, [id]: state };
      yield* announce(states);
      yield* markOpen(selected);
    });
    const tell = (id: MacPermissionId, state: MacPermissionState) => {
      send({
        type: "state",
        id,
        granted: state === "granted",
        refused: state === "refused",
      });
      return learn(id, state);
    };
    const askNotifications = Effect.gen(function* () {
      while (!(yield* mac.notify)) {
        yield* tell("notifications", "refused");
        yield* Effect.sleep(TRY_AGAIN);
      }
      yield* fileSystem.writeFileString(notificationsFile, "").pipe(Effect.ignore);
      yield* tell("notifications", "granted");
    });
    const askMicrophone = Effect.gen(function* () {
      yield* mac.askMicrophone;
      yield* tell("microphone", mac.media("microphone"));
    });
    const watchMicrophone = Effect.gen(function* () {
      yield* Effect.sleep(READ_AGAIN);
      const state = mac.media("microphone");
      if (state !== states.microphone) yield* tell("microphone", state);
    }).pipe(Effect.forever);
    const asking = new Set<string>();

    yield* Effect.forkIn(watchMicrophone, scope);
    yield* child.stdout.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.runForEach((line) =>
        Effect.gen(function* () {
          const decoded = yield* decodeEvent(line).pipe(Effect.option);
          if (Option.isNone(decoded)) return;
          const event = decoded.value;
          switch (event.event) {
            case "read":
              return yield* learn(
                event.id as MacPermissionId,
                event.granted ? "granted" : "unknown",
              );
            case "ask":
              if (asking.has(event.id)) return;
              asking.add(event.id);
              yield* (event.id === "notifications" ? askNotifications : askMicrophone).pipe(
                Effect.ensuring(Effect.sync(() => asking.delete(event.id))),
                Effect.forkIn(scope),
              );
              return;
            case "anew":
              if (asking.has("anew")) return;
              asking.add("anew");
              yield* mac.confirmAnew.pipe(
                Effect.tap((yes) =>
                  Effect.sync(() => {
                    if (yes) send({ type: "start", id: event.id, anew: true });
                  }),
                ),
                Effect.ensuring(Effect.sync(() => asking.delete("anew"))),
                Effect.forkIn(scope),
              );
              return;
            case "focus":
              selected = event.id;
              if (
                listsNeedPlus(mac.systemVersion()) &&
                event.id !== "notifications" &&
                event.id !== "microphone" &&
                states[event.id] !== "granted"
              )
                yield* Effect.forkIn(mac.askList(event.id), scope);
              return yield* markOpen(selected);
            case "restart":
              yield* markOpen(selected);
              return mac.restart();
            case "end":
              yield* unmarkOpen;
              return comeBack(event.done);
          }
        }),
      ),
      Effect.ignore,
      Effect.ensuring(
        Effect.suspend(() => {
          if (card === opened) card = undefined;
          return Scope.close(scope, Exit.void);
        }),
      ),
      Effect.forkIn(owner),
    );
  });

  const openCard = Effect.fn("MacPermissions.openCard")(
    (start: MacPermissionId | null, focus?: MacPermissionId) =>
      opening.withPermits(1)(
        Effect.gen(function* () {
          const helperPath = yield* helper;
          if (bundle === undefined || helperPath === undefined) return false;
          if (card !== undefined) {
            if (start !== null) card.send({ type: "start", id: start });
            else if (focus !== undefined) card.send({ type: "focus", id: focus });
            return true;
          }
          yield* showCard(helperPath, bundle, start, focus);
          return true;
        }).pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Could not show the permission card", cause).pipe(Effect.as(false)),
          ),
        ),
      ),
  );

  return MacPermissions.of({
    openCard,
    isCardOpen: opening.withPermits(1)(Effect.sync(() => card !== undefined)),
    resumeCard: Effect.gen(function* () {
      const [time, focus] = (yield* fileSystem
        .readFileString(openFile)
        .pipe(Effect.orElseSucceed(() => "0"))).split(" ");
      yield* unmarkOpen;
      const helperPath = yield* helper;
      if (bundle === undefined || helperPath === undefined) return;
      const openedAt = Number(time);
      if (!Number.isFinite(openedAt) || (yield* Clock.currentTimeMillis) - openedAt > RESUME_MS)
        return;
      const missing = statusOf(yield* readStates(helperPath, bundle)).permissions.filter(
        ({ granted }) => !granted,
      );
      const next =
        missing.find(({ id }) => id === focus) ?? missing.find(({ optional }) => !optional);
      if (next !== undefined) yield* openCard(null, next.id);
    }),
    read: Effect.gen(function* () {
      const helperPath = yield* helper;
      if (bundle === undefined || helperPath === undefined) return null;
      return statusOf(yield* readStates(helperPath, bundle));
    }),
  });
});

const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const services = yield* Effect.context<
    DesktopEnvironment.DesktopEnvironment | FileSystem.FileSystem
  >();
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fileSystem = yield* FileSystem.FileSystem;
  const dialog = yield* ElectronDialog.ElectronDialog;
  const windows = yield* ElectronWindow.ElectronWindow;
  const bundle =
    environment.platform === "darwin" && environment.isPackaged
      ? appBundlePath(Electron.app.getPath("exe"))
      : undefined;
  const plistValue = (key: string) =>
    spawner
      .string(
        ChildProcess.make(
          "/usr/bin/plutil",
          ["-extract", key, "raw", "-o", "-", `${bundle}/Contents/Info.plist`],
          { stdin: "ignore", stderr: "ignore" },
        ),
      )
      .pipe(
        Effect.timeout("4 seconds"),
        Effect.map((value) => value.trim()),
        Effect.orElseSucceed(() => ""),
      );
  const permissions = yield* makeWith({
    bundle,
    helper: resolveHelperPath("computer-control", "t3-computer-control").pipe(
      Effect.provide(services),
      Effect.map(Option.getOrUndefined),
    ),
    // A renamed copy has its own name and id, and System Settings lists it under those.
    about: Effect.all(
      {
        appId: plistValue("CFBundleIdentifier"),
        appName: plistValue("CFBundleDisplayName"),
      },
      { concurrency: "unbounded" },
    ).pipe(
      Effect.map(({ appId, appName }) => ({
        appId: appId || environment.appUserModelId,
        appName: appName || environment.displayName,
      })),
    ),
    stateDir: environment.stateDir,
    systemVersion: () => process.getSystemVersion(),
    icon: () =>
      environment
        .resolveResourcePathCandidates("icon.png")
        .map((candidate) => Electron.nativeImage.createFromPath(candidate))
        .find((image) => !image.isEmpty())
        ?.resize({ width: 256, height: 256 })
        .toPNG()
        .toString("base64") ?? "",
    media: (kind) => {
      const status = Electron.systemPreferences.getMediaAccessStatus(kind);
      if (status === "granted") return "granted";
      return status === "denied" || status === "restricted" ? "refused" : "unknown";
    },
    mayControl: () => Electron.systemPreferences.isTrustedAccessibilityClient(false),
    askMicrophone: Effect.promise(() =>
      Electron.systemPreferences.askForMediaAccess("microphone").catch(() => false),
    ),
    askList: (id) => {
      switch (id) {
        case "accessibility":
          return Effect.sync(
            () => void Electron.systemPreferences.isTrustedAccessibilityClient(true),
          );
        case "screen-recording":
          return Effect.promise(() =>
            Electron.desktopCapturer
              .getSources({ types: ["screen"], thumbnailSize: { width: 0, height: 0 } })
              .then(
                () => undefined,
                () => undefined,
              ),
          );
        // macOS has no request for this one. It can only notice that Fox tried.
        default:
          return fileSystem
            .open("/Library/Application Support/com.apple.TCC/TCC.db")
            .pipe(Effect.scoped, Effect.ignore);
      }
    },
    notify: showTestNotification,
    announce: (status) => {
      for (const window of Electron.BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) {
          window.webContents.send(MAC_PERMISSIONS_CHANGED_CHANNEL, status);
        }
      }
    },
    returnTo: () => {
      const window = Electron.BrowserWindow.getFocusedWindow();
      return (done) => {
        if (!done || window === null || window.isDestroyed()) return;
        window.show();
        Electron.app.focus({ steal: true });
      };
    },
    restart: () => {
      Electron.app.relaunch();
      Electron.app.quit();
    },
    confirmAnew: Effect.gen(function* () {
      const window = yield* windows.currentMainOrFirst;
      if (Option.isSome(window)) yield* windows.reveal(window.value);
      const { response } = yield* dialog.showMessageBox(
        {
          type: "question",
          message: m(msg("Open System Settings again?")),
          detail: m(
            msg(
              "Fox is not in the list yet. System Settings has to quit and open again to show it.",
            ),
          ),
          buttons: [m(msg("Quit and open again")), m(msg("Cancel"))],
          defaultId: 1,
          cancelId: 1,
        },
        Option.getOrUndefined(window),
      );
      return response === 0;
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not ask about System Settings", error).pipe(Effect.as(false)),
      ),
    ),
  });
  // The card leads away from Fox's window, so the person sees that first.
  yield* Effect.callback<void>((resume) => {
    const seen = () => resume(Effect.void);
    Electron.app.once("browser-window-focus", seen);
    return Effect.sync(() => Electron.app.off("browser-window-focus", seen));
  }).pipe(Effect.andThen(permissions.resumeCard), Effect.forkScoped);
  return permissions;
});

export const layer = Layer.effect(MacPermissions, make);
