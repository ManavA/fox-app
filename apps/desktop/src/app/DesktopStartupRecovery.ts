import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
import {
  DATABASE_USE_FILE,
  type NewerDatabase,
  parseDatabaseUse,
  parseNewerDatabase,
  withoutNewerDatabase,
} from "@t3tools/shared/databaseUse";
import {
  DatabaseSwitchError,
  isDatabaseSwitchError,
  useEarlierDatabase,
} from "@t3tools/shared/databaseSwitch";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type * as Electron from "electron";
import { msg } from "gt-i18n";

import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronTheme from "../electron/ElectronTheme.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { m } from "../i18n/messages.ts";
import * as DesktopUpdates from "../updates/DesktopUpdates.ts";
import type { BackendStartupFailure } from "../backend/DesktopBackendManager.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopObservability from "./DesktopObservability.ts";
import * as DesktopState from "./DesktopState.ts";
import { findOtherFox, type FoxCopy, openOtherFox } from "./OtherFox.ts";
import { escapeHtml, renderHtml } from "../DesktopHtml.ts";
import recoveryTemplate from "./startupRecovery.html?raw";

const RELEASES_URL = "https://github.com/ManavA/fox-app/releases";
// Buttons are plain links to this host; will-navigate cancels them and runs the action.
const ACTION_ORIGIN = "https://startup-recovery.invalid";

const { logInfo, logWarning } = DesktopObservability.makeComponentLogger(
  "desktop-startup-recovery",
);

export type StartupRecoveryOffer =
  | { readonly _tag: "Checking" }
  | { readonly _tag: "Update"; readonly version: string }
  | { readonly _tag: "Downloading"; readonly version: string; readonly percent: number | null }
  | { readonly _tag: "Releases" }
  | ({ readonly _tag: "Open" } & FoxCopy)
  | { readonly _tag: "Latest" }
  | { readonly _tag: "ManagedPolicy" }
  | { readonly _tag: "Retry" }
  | { readonly _tag: "Restart" };

const STARTUP_RECOVERY_ACTIONS = [
  "open",
  "update",
  "releases",
  "retry",
  "earlier",
  "copy",
  "quit",
] as const;
type StartupRecoveryAction = (typeof STARTUP_RECOVERY_ACTIONS)[number];

// Even a build that failed before readiness may have migrated the database past the last good version.
function isRecoveryUpdate(update: DesktopUpdateState, version: string) {
  return (
    version !== update.notAppliedVersion &&
    compareSemverVersions(version, update.currentVersion) > 0
  );
}

export function resolveStartupRecoveryOffer(
  update: DesktopUpdateState,
  kind: BackendStartupFailure["kind"],
): StartupRecoveryOffer {
  if (kind === "missing-folder") return { _tag: "Retry" };
  if (
    update.status === "downloading" &&
    update.availableVersion !== null &&
    isRecoveryUpdate(update, update.availableVersion)
  ) {
    return {
      _tag: "Downloading",
      version: update.availableVersion,
      percent: update.downloadPercent,
    };
  }
  const updateVersion =
    update.downloadedVersion ?? (update.status === "available" ? update.availableVersion : null);
  if (updateVersion !== null && isRecoveryUpdate(update, updateVersion)) {
    return { _tag: "Update", version: updateVersion };
  }
  // A newer release can know a key this one refuses; an older one or the releases page cannot help.
  if (kind === "managed-policy") return { _tag: "ManagedPolicy" };
  if (update.enabled && (update.status === "idle" || update.status === "checking")) {
    return { _tag: "Checking" };
  }
  if (kind === "stops-early") return { _tag: "Restart" };
  return { _tag: "Releases" };
}

/** Whether a Fox of this version can open data that is too new for the running one. */
export const opensNewerData = (newer: NewerDatabase, version: string, thisVersion: string) =>
  compareSemverVersions(version, thisVersion) > 0 &&
  (newer.version === undefined ||
    compareSemverVersions(version, newer.version) > (newer.failed === true ? 0 : -1));

/** `other` is undefined while this computer is still searched, and null when it has no such Fox. */
export function resolveNewerDataOffer(
  update: DesktopUpdateState,
  newer: NewerDatabase,
  other: FoxCopy | null | undefined,
): StartupRecoveryOffer {
  if (other) return { _tag: "Open", ...other };
  if (other === undefined) return { _tag: "Checking" };
  const offer = resolveStartupRecoveryOffer(update, "incompatible-database");
  switch (offer._tag) {
    case "Update":
    case "Downloading":
      return opensNewerData(newer, offer.version, update.currentVersion)
        ? offer
        : { _tag: "Latest" };
    case "Checking":
      return offer;
    default:
      return { _tag: "Latest" };
  }
}

/** A copy from before an update, and what taking it up means here. */
interface EarlierChats {
  readonly path: string;
  readonly savedAt: string;
  readonly newerHead: number;
  /** This version changed the data and never started, so the person goes back to the Fox before it. */
  readonly leave: boolean;
  /** A newer Fox wrote chats after the copy, and brings them back when it opens again. */
  readonly returns: boolean;
}

const actionLink = (action: StartupRecoveryAction, label: string, primary = false) =>
  `<a class="button${primary ? " primary" : ""}" href="${ACTION_ORIGIN}/${action}">${escapeHtml(label)}</a>`;

function describeOffer(offer: StartupRecoveryOffer): { text: string; action: string } {
  switch (offer._tag) {
    case "Checking":
      return { text: m(msg("Checking for a newer version…")), action: "" };
    case "Update":
      return {
        text: m(msg`Version ${{ version: offer.version }} is available. It can contain a fix.`),
        action: actionLink("update", m(msg`Update to ${{ version: offer.version }}`), true),
      };
    case "Downloading":
      return {
        text:
          offer.percent === null
            ? m(msg`Downloading ${{ version: offer.version }}.`)
            : m(
                msg`Downloading ${{ version: offer.version }} (${{ percent: String(Math.floor(offer.percent / 10) * 10) }}%).`,
              ),
        action: "",
      };
    case "Open":
      return {
        text: "",
        action: actionLink("open", m(msg`Open Fox ${{ version: offer.version }}`), true),
      };
    case "Latest":
      return {
        text: "",
        action: actionLink("releases", m(msg("Get the latest Fox")), true),
      };
    case "Releases":
      return {
        text: m(msg("Check the releases page for updates.")),
        action: actionLink("releases", m(msg("Open releases")), true),
      };
    case "ManagedPolicy":
      return {
        text: m(
          msg(
            "Your organization's managed policy stopped Fox from starting. Send the details below to your IT administrator.",
          ),
        ),
        action: "",
      };
    case "Retry":
      return {
        text: m(msg("If it is on an external drive, connect the drive. Then choose Try again.")),
        action: actionLink("retry", m(msg("Try again")), true),
      };
    case "Restart":
      return {
        text: m(
          msg("Fox does not start it again by itself. Try again, or check the releases page."),
        ),
        action: `${actionLink("retry", m(msg("Try again")), true)}${actionLink("releases", m(msg("Open releases")))}`,
      };
  }
}

const paragraph = (text: string) => (text === "" ? "" : `<p>${escapeHtml(text)}</p>`);

function describeProblem(error: DatabaseSwitchError | { readonly notOpened: FoxCopy }): string {
  if (!isDatabaseSwitchError(error)) {
    return m(
      msg`Fox ${{ version: error.notOpened.version }} did not open. You can open it yourself: ${{ place: error.notOpened.path }}`,
    );
  }
  switch (error.problem) {
    case "in-use":
      return m(msg("Another program has your chats open. Quit every other Fox and try again."));
    case "no-space":
      return m(msg("There is not enough free space on the disk. Free up space and try again."));
    case "copy-missing":
      return m(msg("The copy from before the update is gone. Nothing was changed."));
    case "failed":
      return m(msg("Fox could not switch to the copy. Nothing was changed."));
  }
}

function describeEarlier(earlier: EarlierChats, date: string): string {
  const [text, label] = earlier.leave
    ? [
        m(
          msg`This Fox changed your chats for the update and then could not start. You can go back to the Fox you had before, with your chats as they were on ${{ date }}. Fox opens the download page and quits. Everything after that date stays saved.`,
        ),
        m(msg("Go back to the earlier Fox")),
      ]
    : [
        earlier.returns
          ? m(
              msg`You can use this Fox with your chats as they were on ${{ date }}. Everything after that date is missing here. It stays saved, and the newer Fox shows it again. What you write here until then does not appear in the newer Fox.`,
            )
          : m(
              msg`You can use this Fox with your chats as they were on ${{ date }}. Everything after that date is missing here, but stays saved.`,
            ),
        m(msg`Use the chats from before the update (${{ date }})`),
      ];
  return `${paragraph(text)}<div class="actions">${actionLink("earlier", label)}</div>`;
}

export function buildStartupRecoveryHtml(input: {
  readonly appVersion: string;
  readonly failure: BackendStartupFailure;
  readonly offer: StartupRecoveryOffer;
  readonly logDir: string;
  readonly retrying: boolean;
  readonly newer?: NewerDatabase | undefined;
  readonly earlier?: { readonly chats: EarlierChats; readonly date: string } | undefined;
  readonly problem?: string | undefined;
}): string {
  const { newer, earlier } = input;
  const offer = input.retrying
    ? { text: m(msg("Trying again…")), action: "" }
    : describeOffer(input.offer);
  const output = withoutNewerDatabase(input.failure.output).trim();
  const version = input.appVersion;
  const footer =
    input.failure.kind === "incompatible-database" || input.failure.kind === "stops-early"
      ? m(msg`Version ${{ version }}. Logs: ${{ logDir: input.logDir }}`)
      : m(
          msg`Version ${{ version }}. Fox tries again in the background. Logs: ${{ logDir: input.logDir }}`,
        );
  const lines =
    newer === undefined
      ? [input.failure.reason, offer.text]
      : [
          newer.version === undefined
            ? m(
                msg`Your chats were last opened with a newer Fox. This is the older Fox ${{ version }}.`,
              )
            : m(
                msg`Your chats were last opened with Fox ${{ newer: newer.version }}. This is the older Fox ${{ version }}.`,
              ),
          m(msg("Your chats are safe.")),
          input.offer._tag === "Update" ? "" : offer.text,
        ];
  return renderHtml(recoveryTemplate, {
    title: escapeHtml(
      newer === undefined ? m(msg("Fox could not start")) : m(msg("Your chats need a newer Fox")),
    ),
    lines: [...lines, input.problem ?? ""].map(paragraph).join(""),
    action: offer.action,
    quit: actionLink("quit", m(msg({ context: "button, quits the app" })`Quit`)),
    open: newer === undefined || input.problem !== undefined ? "open" : "",
    details: escapeHtml(m(msg("Details"))),
    earlier:
      earlier === undefined || input.retrying ? "" : describeEarlier(earlier.chats, earlier.date),
    copy: actionLink("copy", m(msg("Copy details"))),
    output: escapeHtml(output.length > 0 ? output : m(msg("The server wrote no output."))),
    footer: escapeHtml(footer),
  });
}

/** The copy from before the update that this version began and never finished with a good start. */
export const findUnfinishedUpdate = Effect.fn("desktop.startupRecovery.unfinishedUpdate")(
  function* () {
    const { stateDir, appVersion, path } = yield* DesktopEnvironment.DesktopEnvironment;
    const fileSystem = yield* FileSystem.FileSystem;
    const { unfinished } = parseDatabaseUse(
      yield* fileSystem
        .readFileString(path.join(stateDir, DATABASE_USE_FILE))
        .pipe(Effect.orElseSucceed(() => undefined)),
    );
    if (unfinished?.version !== appVersion) return undefined;
    const name = new RegExp(
      `^statev2\\.before-upgrade-from-${unfinished.from}(?:-\\d+)?\\.sqlite$`,
    );
    const entries = yield* fileSystem.readDirectory(stateDir);
    const copies = yield* Effect.forEach(
      entries.filter((entry) => name.test(entry)),
      (entry) =>
        fileSystem.stat(path.join(stateDir, entry)).pipe(
          Effect.map(({ mtime }) => ({
            path: path.join(stateDir, entry),
            savedAt: DateTime.formatIso(DateTime.makeUnsafe(Option.getOrElse(mtime, () => 0))),
          })),
        ),
    );
    const copy = copies.toSorted((a, b) => (a.savedAt < b.savedAt ? 1 : -1))[0];
    return (
      copy && {
        ...copy,
        newerHead: unfinished.migrationHead,
        leave: true,
        // The failed start wrote no chats, and a later update must not hide the ones that follow.
        returns: false,
      }
    );
  },
  Effect.orElseSucceed(() => undefined),
);

/** Shows a self-contained error window while the primary backend fails to start, so a broken release still opens. */
export const listen: (
  /** Starts the primary backend now instead of at its next scheduled retry. */
  retry: Effect.Effect<void>,
  /** Stops the primary backend and its retries. */
  stop: Effect.Effect<void>,
) => Effect.Effect<
  void,
  never,
  | DesktopState.DesktopState
  | DesktopUpdates.DesktopUpdates
  | DesktopEnvironment.DesktopEnvironment
  | ElectronApp.ElectronApp
  | ElectronShell.ElectronShell
  | ElectronTheme.ElectronTheme
  | ElectronWindow.ElectronWindow
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | Scope.Scope
> = Effect.fn("desktop.startupRecovery.listen")(function* (retry, stop) {
  const { primaryBackendStartup, quitting } = yield* DesktopState.DesktopState;
  const updates = yield* DesktopUpdates.DesktopUpdates;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const electronApp = yield* ElectronApp.ElectronApp;
  const electronShell = yield* ElectronShell.ElectronShell;
  const electronTheme = yield* ElectronTheme.ElectronTheme;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const context = yield* Effect.context<
    | ChildProcessSpawner.ChildProcessSpawner
    | FileSystem.FileSystem
    | DesktopEnvironment.DesktopEnvironment
  >();
  const runFork = Effect.runForkWith(context);

  const windowRef = yield* Ref.make(Option.none<Electron.BrowserWindow>());
  const failureRef = yield* Ref.make(Option.none<BackendStartupFailure>());
  const renderedHtmlRef = yield* Ref.make("");
  const retryingRef = yield* Ref.make(false);
  const checkedRef = yield* Ref.make(false);
  let backendHasStarted = false;
  const { latest, changes: updateChanges } = yield* updates.subscribe;
  const updateStateRef = yield* Ref.make(latest);

  const newerRef = yield* Ref.make<NewerDatabase | undefined>(undefined);
  const otherFoxRef = yield* Ref.make<FoxCopy | null | undefined>(undefined);
  const unfinishedRef = yield* Ref.make<EarlierChats | undefined>(undefined);
  const problemRef = yield* Ref.make<string | undefined>(undefined);

  const offer = Effect.gen(function* () {
    const state = yield* Ref.get(updateStateRef);
    const newer = yield* Ref.get(newerRef);
    if (newer !== undefined) {
      return resolveNewerDataOffer(state, newer, yield* Ref.get(otherFoxRef));
    }
    const failure = yield* Ref.get(failureRef);
    return resolveStartupRecoveryOffer(
      state,
      Option.isSome(failure) ? failure.value.kind : "generic",
    );
  });

  const earlierChats = Effect.gen(function* () {
    const newer = yield* Ref.get(newerRef);
    if (newer === undefined) return yield* Ref.get(unfinishedRef);
    // Only when no newer Fox can be opened or loaded.
    if (newer.copy === undefined || (yield* offer)._tag !== "Latest") return undefined;
    return {
      ...newer.copy,
      newerHead: newer.databaseHead,
      leave: false,
      returns: newer.failed !== true,
    } satisfies EarlierChats;
  });

  const formatDate = Effect.fnUntraced(function* (iso: string) {
    const locale = yield* electronApp.systemLocale;
    return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(
      DateTime.toEpochMillis(DateTime.makeUnsafe(iso)),
    );
  });

  const render = Effect.gen(function* () {
    const window = yield* Ref.get(windowRef);
    const failure = yield* Ref.get(failureRef);
    if (Option.isNone(window) || Option.isNone(failure) || window.value.isDestroyed()) return;
    const chats = yield* earlierChats;
    const html = buildStartupRecoveryHtml({
      appVersion: environment.appVersion,
      failure: failure.value,
      offer: yield* offer,
      logDir: environment.logDir,
      retrying: yield* Ref.get(retryingRef),
      newer: yield* Ref.get(newerRef),
      earlier: chats && { chats, date: yield* formatDate(chats.savedAt) },
      problem: yield* Ref.get(problemRef),
    });
    if ((yield* Ref.getAndSet(renderedHtmlRef, html)) === html) return;
    void window.value.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  });

  const runAction = Effect.fn("desktop.startupRecovery.runAction")(function* (
    action: StartupRecoveryAction,
  ) {
    yield* logInfo("startup recovery action", { action });
    const current = yield* offer;
    switch (action) {
      case "open": {
        if (current._tag !== "Open") return;
        // The newer Fox shares this one's profile, whose lock would turn it away.
        yield* electronApp.releaseSingleInstanceLock;
        if (yield* openOtherFox(current)) {
          yield* electronApp.quit;
          return;
        }
        yield* electronApp.requestSingleInstanceLock({});
        yield* Ref.set(problemRef, describeProblem({ notOpened: current }));
        yield* Ref.set(otherFoxRef, null);
        yield* render;
        return;
      }
      case "earlier": {
        const chats = yield* earlierChats;
        if (chats === undefined || (yield* Ref.getAndSet(retryingRef, true))) return;
        yield* Ref.set(problemRef, undefined);
        yield* render;
        yield* stop;
        const switched = yield* Effect.tryPromise({
          try: () =>
            useEarlierDatabase({
              dbPath: environment.path.join(environment.stateDir, "statev2.sqlite"),
              copyPath: chats.path,
              newerHead: chats.newerHead,
              returns: chats.returns,
            }),
          catch: (cause) =>
            isDatabaseSwitchError(cause)
              ? cause
              : new DatabaseSwitchError({ problem: "failed", cause }),
        }).pipe(Effect.result);
        if (switched._tag === "Failure") {
          yield* logWarning("could not use the earlier chats", {
            problem: switched.failure.problem,
          });
          yield* Ref.set(retryingRef, false);
          yield* Ref.set(problemRef, describeProblem(switched.failure));
          yield* render;
          if (chats.leave) yield* retry;
          return;
        }
        yield* logInfo("using the chats from before an update", { newer: switched.success.newer });
        if (chats.leave) {
          yield* electronShell.openExternal(RELEASES_URL);
          yield* electronApp.quit;
          return;
        }
        yield* Ref.set(newerRef, undefined);
        yield* retry;
        return;
      }
      case "update": {
        if (current._tag !== "Update") return;
        let state = yield* updates.getState;
        if (state.downloadedVersion === null) {
          // The download re-checks first, so it can fetch a newer build than the one offered.
          const download = yield* updates.download;
          if (!download.completed) return;
          state = download.state;
        }
        if (state.downloadedVersion !== null && isRecoveryUpdate(state, state.downloadedVersion)) {
          yield* updates.installPrepared(state.downloadedVersion);
        }
        return;
      }
      case "releases":
        yield* electronShell.openExternal(RELEASES_URL);
        return;
      case "retry":
        if (current._tag !== "Retry" && current._tag !== "Restart") return;
        if (yield* Ref.getAndSet(retryingRef, true)) return;
        yield* render;
        yield* retry;
        return;
      case "copy": {
        const failure = yield* Ref.get(failureRef);
        if (Option.isNone(failure)) return;
        yield* electronShell.copyText(
          `Fox ${environment.appVersion} (${environment.platform} ${environment.processArch}) could not start.\n${failure.value.reason}\n\n${withoutNewerDatabase(failure.value.output)}`,
        );
        return;
      }
      case "quit":
        yield* electronApp.quit;
        return;
    }
  });

  const show = Effect.fn("desktop.startupRecovery.show")(
    function* () {
      if (yield* Ref.get(quitting)) return;
      // A visible boot shell still needs recovery if the backend has never started.
      const main = yield* electronWindow.main;
      if (
        backendHasStarted &&
        !Option.exists(
          yield* Ref.get(failureRef),
          (failure) =>
            failure.kind === "incompatible-database" ||
            failure.kind === "missing-folder" ||
            failure.kind === "stops-early",
        ) &&
        Option.isSome(main) &&
        !main.value.isDestroyed() &&
        main.value.isVisible()
      )
        return;
      const existing = yield* Ref.get(windowRef);
      if (Option.isSome(existing) && !existing.value.isDestroyed()) {
        yield* render;
        yield* electronWindow.reveal(existing.value);
        return;
      }
      const shouldUseDarkColors = yield* electronTheme.shouldUseDarkColors;
      const window = yield* electronWindow.create(
        {
          width: 640,
          height: 480,
          minWidth: 420,
          minHeight: 320,
          show: false,
          title:
            (yield* Ref.get(newerRef)) === undefined
              ? m(msg("Fox could not start"))
              : m(msg("Your chats need a newer Fox")),
          autoHideMenuBar: true,
          backgroundColor: shouldUseDarkColors ? "#000000" : "#ffffff",
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            javascript: false,
          },
        },
        { auxiliary: true },
      );
      window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      window.webContents.on("will-navigate", (event, url) => {
        event.preventDefault();
        const action = STARTUP_RECOVERY_ACTIONS.find((name) => url === `${ACTION_ORIGIN}/${name}`);
        if (action !== undefined) runFork(runAction(action));
      });
      window.once("ready-to-show", () => {
        if (!window.isDestroyed()) window.show();
      });
      window.once("closed", () => {
        runFork(
          Ref.set(windowRef, Option.none()).pipe(Effect.andThen(Ref.set(renderedHtmlRef, ""))),
        );
      });
      yield* Ref.set(windowRef, Option.some(window));
      yield* render;
      yield* logInfo("startup recovery window shown");
    },
    Effect.catch((error) =>
      logWarning("could not show startup recovery", { errorTag: error._tag }),
    ),
  );

  const close = Effect.gen(function* () {
    const window = yield* Ref.getAndSet(windowRef, Option.none());
    if (Option.isSome(window) && !window.value.isDestroyed()) window.value.close();
  });

  const closeWhenMainReady = Effect.gen(function* () {
    if ((yield* SubscriptionRef.get(primaryBackendStartup))._tag !== "Ready") return;
    const main = yield* electronWindow.main;
    if (Option.isSome(main) && !main.value.isDestroyed() && main.value.isVisible()) yield* close;
  });

  yield* electronApp.on(
    "browser-window-created",
    (_event: Electron.Event, window: Electron.BrowserWindow) => {
      window.on("show", () => runFork(closeWhenMainReady));
    },
  );

  yield* updateChanges.pipe(
    Stream.runForEach((state) => Ref.set(updateStateRef, state).pipe(Effect.andThen(render))),
    Effect.forkScoped,
  );

  yield* SubscriptionRef.changes(primaryBackendStartup).pipe(
    Stream.runForEach(
      Effect.fn("desktop.startupRecovery.onStartupChange")(function* (startup) {
        if (startup._tag === "Ready") {
          backendHasStarted = true;
          yield* Ref.set(retryingRef, false);
          yield* Ref.set(failureRef, Option.none());
          yield* Ref.set(newerRef, undefined);
          yield* Ref.set(problemRef, undefined);
          yield* closeWhenMainReady;
          return;
        }
        if (startup._tag !== "Failing") return;
        const previous = yield* Ref.get(failureRef);
        const retried = yield* Ref.getAndSet(retryingRef, false);
        if (
          !retried &&
          startup.kind === "missing-folder" &&
          Option.exists(previous, (failure) => failure.reason === startup.reason)
        )
          return;
        // Keep the first crash details, but replace them if a retry found a specific refusal or the
        // missing folder is back.
        if (
          !retried &&
          Option.isSome(previous) &&
          previous.value.kind !== "missing-folder" &&
          (startup.kind === "generic" || previous.value.kind === startup.kind)
        )
          return;
        const { _tag, ...failure } = startup;
        yield* Ref.set(failureRef, Option.some(failure));
        const newer =
          failure.kind === "incompatible-database" ? parseNewerDatabase(failure.output) : undefined;
        yield* Ref.set(newerRef, newer);
        yield* Ref.set(
          unfinishedRef,
          failure.kind === "generic" || failure.kind === "stops-early"
            ? yield* findUnfinishedUpdate()
            : undefined,
        );
        if (newer !== undefined) {
          yield* Ref.set(otherFoxRef, undefined);
          yield* findOtherFox(newer.app, (version) =>
            opensNewerData(newer, version, environment.appVersion),
          ).pipe(
            Effect.flatMap((copy) => Ref.set(otherFoxRef, copy ?? null)),
            Effect.andThen(render),
            Effect.forkScoped,
          );
        }
        // The backend manager already logs each failure's reason.
        yield* logWarning("primary backend failing to start");
        yield* show();
        if (startup.kind !== "missing-folder" && !(yield* Ref.getAndSet(checkedRef, true))) {
          yield* updates.check("startup-recovery").pipe(Effect.forkScoped);
        }
      }),
    ),
    Effect.catchCause((cause) =>
      Effect.logWarning("startup recovery stopped", cause).pipe(
        Effect.annotateLogs({ component: "desktop-startup-recovery" }),
      ),
    ),
    Effect.forkScoped,
  );

  // macOS keeps running with no windows; the Dock icon must bring the error back.
  yield* electronApp.on("activate", () => {
    runFork(
      Ref.get(failureRef).pipe(
        Effect.flatMap((failure) => (Option.isSome(failure) ? show() : Effect.void)),
      ),
    );
  });
});
