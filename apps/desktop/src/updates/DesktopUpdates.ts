import {
  DESKTOP_UPDATE_RESTART_MARKER_FILE,
  DESKTOP_UPDATE_IN_PROGRESS_MARKER_FILE,
  DESKTOP_UPDATE_IN_PROGRESS_TTL_MS,
  RunningWork,
} from "@t3tools/contracts/desktopBootstrap";
import {
  DesktopUpdateChannelSchema,
  type DesktopRuntimeInfo,
  type DesktopUpdateActionResult,
  type DesktopUpdateChannel,
  type DesktopUpdateCheckResult,
  type DesktopUpdatePreferences,
  type DesktopUpdateState,
  type DesktopUpdatePostpone,
} from "@t3tools/contracts/ipc";
import { errorTag } from "@t3tools/shared/observability";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { FOX_RELEASES_REPOSITORY, FoxReleasesPublished } from "@t3tools/shared/foxReleases";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { msg } from "gt-i18n";

import * as DesktopBackendManager from "../backend/DesktopBackendManager.ts";
import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import type { IdleAttempt } from "../backend/DesktopServerWork.ts";
import * as DesktopWaitingSwitch from "../backend/DesktopWaitingSwitch.ts";
import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopNetworkCost from "../app/DesktopNetworkCost.ts";
import * as DesktopObservability from "../app/DesktopObservability.ts";
import type { QuitInstallSteps } from "../app/DesktopLifecycle.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as ElectronPowerMonitor from "../electron/ElectronPowerMonitor.ts";
import * as ElectronUpdater from "../electron/ElectronUpdater.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { m, onLocaleChange } from "../i18n/messages.ts";
import * as IpcChannels from "../ipc/channels.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopSshEnvironment from "../ssh/DesktopSshEnvironment.ts";
import * as DesktopUpdatePolicy from "./DesktopUpdatePolicy.ts";
import {
  AWAY_NOTICE,
  GAP_COUNTDOWN,
  MANDATORY_RETRY,
  endsWorkAt,
  evaluateAutoInstall,
  getAutoInstallPostponeUntil,
  isMandatory,
  measureOffer,
} from "./autoInstallPolicy.ts";
import {
  getBuildReleasePolicyPublicKey,
  readReleasePolicy,
  releaseRolloutBucket,
} from "./releasePolicy.ts";
import { getAppCacheDir } from "electron-updater/out/AppAdapter.js";
import {
  checkDesktopUpdateDiskSpace,
  pruneDesktopUpdateBackups,
  saveDesktopUpdateBackup,
} from "./desktopUpdateBackup.ts";
import { FoxReleaseProvider } from "./FoxReleaseProvider.ts";
import { canReplaceMacApp, sha512Of, versionInMacArchive } from "./installChecks.ts";
import {
  normalizeDesktopUpdateReleaseNotes,
  releaseNotesOfOfferedVersion,
} from "./releaseNotes.ts";
import { desktopUpdateChannelOf, isBetaVersion } from "@t3tools/shared/cliRelease";
import { compareSemverVersions } from "@t3tools/shared/semver";
import {
  createInitialDesktopUpdateState,
  reduceDesktopUpdateStateOnCheckFailure,
  reduceDesktopUpdateStateOnCheckStart,
  reduceDesktopUpdateStateOnDownloadComplete,
  reduceDesktopUpdateStateOnDownloadFailure,
  reduceDesktopUpdateStateOnDownloadLost,
  reduceDesktopUpdateStateOnDownloadProgress,
  reduceDesktopUpdateStateOnDownloadStart,
  reduceDesktopUpdateStateOnInstallFailure,
  reduceDesktopUpdateStateOnNoUpdate,
  reduceDesktopUpdateStateOnUpdateAvailable,
  resolveNotAppliedInstallVersion,
} from "./updateMachine.ts";

const CHANNEL_CHANGE_RETRY_DELAY = Duration.seconds(1);
const CHANNEL_CHANGE_RETRIES = 30;
const AUTO_UPDATE_STARTUP_DELAY = "15 seconds";
const AUTO_UPDATE_POLL_INTERVAL = "1 hour";
const AUTO_UPDATE_RETRY_DELAY = "2 minutes";
const AutoInstallRecord = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.String,
    availableAt: Schema.Finite,
    waited: Schema.optionalKey(Schema.Finite),
    withdrawn: Schema.optionalKey(Schema.Boolean),
    feed: Schema.optionalKey(Schema.String),
    installAttempts: Schema.optionalKey(Schema.Finite),
    retryInstallAt: Schema.optionalKey(Schema.Finite),
    requiredOfferedAt: Schema.optionalKey(Schema.Finite),
    postponeUntil: Schema.optionalKey(Schema.Finite),
    countdownAt: Schema.optionalKey(Schema.Finite),
    minimumVersion: Schema.optionalKey(Schema.String),
    installBy: Schema.optionalKey(Schema.Finite),
    reason: Schema.optionalKey(Schema.String),
  }),
);
type AutoInstallRecord = typeof AutoInstallRecord.Type;
const encodeAutoInstallRecord = Schema.encodeEffect(AutoInstallRecord);
const decodeAutoInstallRecord = Schema.decodeUnknownEffect(AutoInstallRecord);
const sameAutoInstallRecord = Schema.toEquivalence(AutoInstallRecord);
const sameBlockers = Schema.toEquivalence(Schema.Array(RunningWork));

const HOUR_MS = 60 * 60_000;
const UNSEEN_GAP_MS = 60_000;
/** How much of the time since the offer a crash may lose. */
const SAVE_WAITED_EVERY_MS = 5 * 60_000;
/** The saved attempts decide when a failed download is due; this only looks at them. */
const MANDATORY_DOWNLOAD_LOOK_MS = 5 * 60_000;
const LONGEST_INSTALL_RETRY_MS = 24 * HOUR_MS;
const installRetryDelayMs = (attempts: number) =>
  Math.min(MANDATORY_RETRY * 4 ** (attempts - 1), LONGEST_INSTALL_RETRY_MS);
const downloadRetryDelayMs = (failures: number) => Math.min(4 ** (failures - 1), 72) * HOUR_MS;
const DOWNLOAD_HISTORY_LIMIT = 8;
const UPDATE_CHECK_WAIT = Duration.seconds(90);
// The Windows installer can take over a minute to replace the app (Defender scans the payload), and
// an old-version launch in that window is not a failed install.
const INSTALL_APPLY_GRACE_MS = 5 * 60_000;

type UpdateAction = "check" | "download" | "install" | "install-recovery" | "channel";

interface DesktopPreparedUpdateInstallResult extends DesktopUpdateActionResult {
  readonly failed: boolean;
}

const AppUpdateYmlConfig = Schema.Record(Schema.String, Schema.String);
type AppUpdateYmlConfig = typeof AppUpdateYmlConfig.Type;

const UpdateInfo = Schema.Struct({
  version: Schema.String,
  // Malformed notes must not block update-state decoding; normalizeDesktopUpdateReleaseNotes validates separately.
  releaseNotes: Schema.optional(Schema.Unknown),
  releaseName: Schema.optional(Schema.NullOr(Schema.String)),
  releaseDate: Schema.optional(Schema.String),
  downloadedFile: Schema.optional(Schema.String),
  files: Schema.optional(
    Schema.Array(Schema.Struct({ sha512: Schema.String, size: Schema.optional(Schema.Number) })),
  ),
});

const DownloadProgressInfo = Schema.Struct({
  percent: Schema.Number,
});
export const DESKTOP_UPDATE_INSTALL_RECORD_FILE = "desktop-update-install.json";
const DesktopUpdateInstallRecord = Schema.fromJsonString(
  Schema.Struct({
    fromVersion: Schema.String,
    targetVersion: Schema.String,
    startedAt: Schema.optional(Schema.Number),
    startupAttempts: Schema.optionalKey(Schema.Number),
  }),
);
const decodeInstallRecord = Schema.decodeUnknownEffect(DesktopUpdateInstallRecord);
const encodeInstallRecord = Schema.encodeEffect(DesktopUpdateInstallRecord);

// Squirrel.Mac's staged install request. Its other fields must survive the rewrite.
const SquirrelInstallState = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown));
const decodeSquirrelInstallState = Schema.decodeUnknownEffect(SquirrelInstallState);
const encodeSquirrelInstallState = Schema.encodeEffect(SquirrelInstallState);

const DownloadAttempts = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({ version: Schema.String, retryAt: Schema.Number, failures: Schema.Number }),
  ),
);
const decodeDownloadAttempts = Schema.decodeUnknownOption(DownloadAttempts);
const encodeDownloadAttempts = Schema.encodeEffect(DownloadAttempts);

const decodeAppUpdateYmlConfig = Schema.decodeUnknownEffect(AppUpdateYmlConfig);
const decodeUpdateInfo = Schema.decodeUnknownEffect(UpdateInfo);
const decodeDownloadProgressInfo = Schema.decodeUnknownEffect(DownloadProgressInfo);

const currentIsoTimestamp = DateTime.now.pipe(Effect.map(DateTime.formatIso));

export class DesktopUpdateActionInProgressError extends Schema.TaggedError<DesktopUpdateActionInProgressError>()(
  "DesktopUpdateActionInProgressError",
  {
    action: Schema.Literals(["check", "download", "install", "channel"]),
    requestedChannel: DesktopUpdateChannelSchema,
  },
) {
  override get message(): string {
    return `Cannot change the desktop update channel to ${this.requestedChannel} while an update ${this.action} action is in progress.`;
  }
}

export class DesktopUpdateChannelPersistenceError extends Schema.TaggedError<DesktopUpdateChannelPersistenceError>()(
  "DesktopUpdateChannelPersistenceError",
  {
    channel: DesktopUpdateChannelSchema,
    cause: Schema.instanceOf(DesktopAppSettings.DesktopSettingsWriteError),
  },
) {
  override get message(): string {
    return `Failed to persist the ${this.channel} desktop update channel.`;
  }
}

export class DesktopUpdatePollerError extends Schema.TaggedError<DesktopUpdatePollerError>()(
  "DesktopUpdatePollerError",
  {
    poller: Schema.Literals(["startup", "poll", "resume"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Desktop update ${this.poller} poller failed.`;
  }
}

export class DesktopUpdateEventHandlingError extends Schema.TaggedError<DesktopUpdateEventHandlingError>()(
  "DesktopUpdateEventHandlingError",
  {
    event: Schema.Literals(["update-available", "download-progress", "update-downloaded"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to handle desktop update ${this.event} event.`;
  }
}

export class DesktopUpdaterReportedError extends Schema.TaggedError<DesktopUpdaterReportedError>()(
  "DesktopUpdaterReportedError",
  {
    operation: Schema.Literals(["check", "download", "install", "channel", "background"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Desktop updater ${this.operation} operation reported an error.`;
  }
}

export class DesktopUpdateUnexpectedActionError extends Schema.TaggedError<DesktopUpdateUnexpectedActionError>()(
  "DesktopUpdateUnexpectedActionError",
  {
    action: Schema.Literals(["download", "install"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Desktop update ${this.action} action failed unexpectedly.`;
  }
}

export class DesktopUpdateChannelManagedError extends Schema.TaggedError<DesktopUpdateChannelManagedError>()(
  "DesktopUpdateChannelManagedError",
  {
    channel: DesktopUpdateChannelSchema,
    policyMessage: Schema.String,
  },
) {
  override get message(): string {
    return `${this.policyMessage} The ${this.channel} channel is not available.`;
  }
}

export const DesktopUpdateSetChannelError = Schema.Union([
  DesktopUpdateActionInProgressError,
  DesktopUpdateChannelPersistenceError,
  DesktopUpdateChannelManagedError,
]);
export type DesktopUpdateSetChannelError = typeof DesktopUpdateSetChannelError.Type;

export class DesktopUpdates extends Context.Service<
  DesktopUpdates,
  {
    readonly getState: Effect.Effect<DesktopUpdateState>;
    readonly isActionActive: Effect.Effect<boolean>;
    readonly isInstallActive: Effect.Effect<boolean>;
    readonly subscribe: Effect.Effect<
      {
        readonly latest: DesktopUpdateState;
        readonly changes: Stream.Stream<DesktopUpdateState>;
      },
      never,
      Scope.Scope
    >;
    readonly emitState: Effect.Effect<void>;
    readonly disabledReason: Effect.Effect<Option.Option<string>>;
    readonly configure: Effect.Effect<void, never, Scope.Scope>;
    /** `minimumVersion` is a track switch's checked release; nothing older is offered after. */
    readonly setChannel: (
      channel: DesktopUpdateChannel,
      options?: { readonly minimumVersion?: string | undefined },
    ) => Effect.Effect<DesktopUpdateState, DesktopUpdateSetChannelError>;
    readonly setPreferences: (
      preferences: DesktopUpdatePreferences,
    ) => Effect.Effect<DesktopUpdateState, DesktopAppSettings.DesktopSettingsWriteError>;
    /** `allowDowngrade` is for a guarded track switch, which checked that older release. */
    readonly check: (
      reason: string,
      options?: { readonly allowDowngrade?: boolean },
    ) => Effect.Effect<DesktopUpdateCheckResult>;
    readonly download: Effect.Effect<DesktopUpdateActionResult>;
    readonly install: Effect.Effect<DesktopUpdateActionResult>;
    readonly installOnQuit: (steps: QuitInstallSteps) => Effect.Effect<boolean>;
    readonly noteStartup: Effect.Effect<void>;
    readonly markStartupHealthy: Effect.Effect<void>;
    readonly setRecordingCheck: (check: Effect.Effect<boolean>) => Effect.Effect<void>;
    /** Waits for running work, unless `now` says that the caller has dealt with it. */
    readonly installPrepared: (
      expectedVersion: string,
      options?: { readonly now?: boolean },
    ) => Effect.Effect<DesktopPreparedUpdateInstallResult>;
  }
>()("@t3tools/desktop/updates/DesktopUpdates") {}

const {
  logInfo: logUpdaterInfo,
  logWarning: logUpdaterWarning,
  logError: logUpdaterError,
} = DesktopObservability.makeComponentLogger("desktop-updater");

function redactMessage(message: string): string {
  return (message.split(/[\r\n]/, 1)[0] ?? "")
    .replace(/\b(?:https?|file):\/\/[^\s"'<>]+/gi, "[redacted URL]")
    .replace(/\b(?:Bearer|Basic)\s+[^\s,;]+/gi, "[redacted credential]")
    .replace(
      /\b(?:authorization|proxy-authorization|cookie|set-cookie)\s*[:=].*$/gi,
      "[redacted header]",
    )
    .replace(
      /\b[\w-]*(?:token|password|secret|credential|api[_-]?key)[\w-]*\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
      "[redacted credential]",
    )
    .slice(0, 512)
    .replace(/\p{Surrogate}$/u, "");
}

function summarizeCause(cause: unknown, depth: number): string {
  if (depth >= 3) return "[truncated cause]";
  if (Cause.isCause(cause)) {
    return cause.reasons
      .slice(0, 3)
      .map((reason) =>
        reason._tag === "Fail"
          ? summarizeCause(reason.error, depth + 1)
          : reason._tag === "Die"
            ? summarizeCause(reason.defect, depth + 1)
            : "Interrupted",
      )
      .join("; ");
  }
  if (typeof cause === "string") return redactMessage(cause);
  if (typeof cause !== "object" || cause === null) return errorTag(cause);

  const error = cause as {
    readonly message?: unknown;
    readonly code?: unknown;
    readonly cause?: unknown;
  };
  const code =
    typeof error.code === "string" && /^[A-Z][A-Z0-9_]{0,127}$/.test(error.code)
      ? ` [${error.code}]`
      : "";
  const message = typeof error.message === "string" ? `: ${redactMessage(error.message)}` : "";
  const nested =
    error.cause === undefined ? "" : `; caused by ${summarizeCause(error.cause, depth + 1)}`;
  return `${errorTag(cause)}${code}${message}${nested}`;
}

export function describeUpdateErrorCause(cause: unknown): string {
  try {
    return summarizeCause(cause, 0)
      .slice(0, 1024)
      .replace(/\p{Surrogate}$/u, "");
  } catch {
    return "UnknownError";
  }
}

function parseAppUpdateYml(raw: string): Effect.Effect<Option.Option<AppUpdateYmlConfig>> {
  const entries: Record<string, string> = {};
  for (const line of raw.split("\n")) {
    const match = line.match(/^(\w+):\s*(.+)$/);
    if (match?.[1] && match[2]) {
      entries[match[1]] = match[2].trim();
    }
  }

  return decodeAppUpdateYmlConfig(entries).pipe(
    Effect.map((config) => (config.provider ? Option.some(config) : Option.none())),
    Effect.orElseSucceed(() => Option.none<AppUpdateYmlConfig>()),
  );
}

function createBaseUpdateState(
  channel: DesktopUpdateChannel,
  disabledReason: Option.Option<string>,
  manualInstall: boolean,
  environment: DesktopEnvironment.DesktopEnvironment["Service"],
): DesktopUpdateState {
  const canCheck = Option.isNone(disabledReason);
  return {
    ...createInitialDesktopUpdateState(environment.appVersion, environment.runtimeInfo, channel),
    enabled: canCheck && !manualInstall,
    status: canCheck ? "idle" : "disabled",
    message: Option.getOrNull(disabledReason),
  };
}

function getCanRetryFromState(state: DesktopUpdateState): boolean {
  return state.availableVersion !== null || state.downloadedVersion !== null;
}

function isOffered(state: DesktopUpdateState): boolean {
  return state.status === "available" || state.status === "manual" || state.status === "downloaded";
}

function shouldBroadcastDownloadProgress(
  currentState: DesktopUpdateState,
  nextPercent: number,
): boolean {
  if (currentState.status === "downloaded") {
    return false;
  }
  if (currentState.status !== "downloading") {
    return true;
  }

  const currentPercent = currentState.downloadPercent;
  if (currentPercent === null) {
    return true;
  }

  const previousStep = Math.floor(currentPercent / 10);
  const nextStep = Math.floor(nextPercent / 10);
  return nextStep !== previousStep || nextPercent === 100;
}

// Distribution packages can unpack a .deb with its package-type marker intact.
// Ask dpkg about the running binary before enabling update checks or downloads.
const dpkgOwnsExecutable = Effect.fn("desktop.updates.dpkgOwnsExecutable")(
  function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const executable = yield* HostProcess.ExecutablePath;

    // Startup waits for this, and --search scans the files of every installed package.
    const packageFiles = yield* fileSystem
      .readFileString("/var/lib/dpkg/info/fox-desktop.list")
      .pipe(Effect.orElseSucceed(() => ""));
    const executableName = executable.slice(executable.lastIndexOf("/"));
    for (const file of packageFiles.split("\n")) {
      if (!file.endsWith(executableName)) continue;
      // dpkg records the path before symlinks such as a relocated /opt; execPath is resolved.
      const resolved = yield* fileSystem.realPath(file).pipe(Effect.orElseSucceed(() => file));
      if (resolved === executable) return true;
    }

    const code = yield* spawner.exitCode(
      // --search treats its arguments as patterns, even without a shell.
      ChildProcess.make("dpkg", ["--search", executable.replace(/[\\*?[]/g, "\\$&")], {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
        forceKillAfter: "1 second",
      }),
    );
    return code === 0;
  },
  Effect.timeout("2 seconds"),
  Effect.orElseSucceed(() => false),
);

function getAutoUpdateDisabledReason(args: {
  policy: DesktopUpdatePolicy.UpdatePolicy;
  isDevelopment: boolean;
  isPackaged: boolean;
  platform: NodeJS.Platform;
  manualInstall: boolean;
  disabledByEnv: boolean;
  hasUpdateFeedConfig: boolean;
  published: boolean;
}): string | null {
  if (!args.published && args.policy.feedUrl !== undefined) {
    return m(
      msg("Fox does not update itself yet. To get a newer version, install a newer Fox build."),
    );
  }
  if (args.policy.mode === "off") {
    return args.policy.message ?? "Updates are turned off on this machine.";
  }
  if (!args.hasUpdateFeedConfig) {
    return "Automatic updates are not available because no update feed is configured.";
  }
  if (args.isDevelopment || !args.isPackaged) {
    return "Automatic updates are only available in packaged production builds.";
  }
  // A switch for developers: nobody holds back the updates of a release with it.
  if (args.disabledByEnv && !args.published) {
    return "Automatic updates are disabled by the T3CODE_DISABLE_AUTO_UPDATE setting.";
  }
  if (args.manualInstall) return null;
  if (args.platform === "linux") {
    if (args.policy.feedUrl !== undefined) return args.policy.message;
    return m(
      msg(
        "If you extracted an AppImage, point your shortcut to the original AppImage or install the .deb on Ubuntu or Debian. If you used a package manager, update through it.",
      ),
    );
  }
  return null;
}

// GitHub answers 404 or 406 for the newest stable release while there are only betas.
function isMissingRelease(cause: unknown): boolean {
  if (!(cause instanceof Error) || !("code" in cause)) return false;
  return (
    cause.code === "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND" ||
    cause.code === "ERR_UPDATER_NO_PUBLISHED_VERSIONS" ||
    (cause.code === "ERR_UPDATER_LATEST_VERSION_NOT_FOUND" &&
      /HttpError: 40[46]\b/.test(cause.message))
  );
}

const isBackgroundCheck = (reason: string) => /^(?:startup|poll|resume)(?:-retry)?$/.test(reason);

const trackLabel = (channel: DesktopUpdateChannel) =>
  channel === "nightly" ? "Nightly" : "Stable";

// Clients localize `trackMismatch`; this English text serves older renderers and remote reports.
const trackMismatchMessage = (build: DesktopUpdateChannel, saved: DesktopUpdateChannel) =>
  `This ${trackLabel(build)} build can't update from the ${trackLabel(saved)} track on its own. Switch the update track back to ${trackLabel(build)}, or use Review beside Update track to retry the switch to ${trackLabel(saved)}.`;

function isArm64HostRunningIntelBuild(runtimeInfo: DesktopRuntimeInfo): boolean {
  return runtimeInfo.hostArch === "arm64" && runtimeInfo.appArch === "x64";
}

/** @public */
export const make = Effect.gen(function* () {
  const config = yield* DesktopConfig.DesktopConfig;
  const pool = yield* DesktopBackendPool.DesktopBackendPool;
  const sshEnvironment = yield* DesktopSshEnvironment.DesktopSshEnvironment;
  const desktopState = yield* DesktopState.DesktopState;
  const electronUpdater = yield* ElectronUpdater.ElectronUpdater;
  const powerMonitor = yield* ElectronPowerMonitor.ElectronPowerMonitor;
  const networkCost = yield* DesktopNetworkCost.DesktopNetworkCost;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fileSystem = yield* FileSystem.FileSystem;
  const desktopSettings = yield* DesktopAppSettings.DesktopAppSettings;
  const policy = yield* DesktopUpdatePolicy.DesktopUpdatePolicy;
  const published = yield* FoxReleasesPublished;
  const waitingSwitch = yield* DesktopWaitingSwitch.DesktopWaitingSwitch;
  const serviceScope = yield* Effect.scope;
  const random = yield* SecureRandom.SecureRandom;
  const installCheckServices = yield* Effect.context<
    FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
  >();

  const activeUpdateActionRef = yield* Ref.make<Option.Option<UpdateAction>>(Option.none());
  const installRunningBackendsRef = yield* Ref.make<
    ReadonlyArray<DesktopBackendPool.DesktopBackendInstance>
  >([]);
  const finishedUpdateActions = yield* PubSub.unbounded<UpdateAction>();
  const updaterConfiguredRef = yield* Ref.make(false);
  const lastCheckFailedRef = yield* Ref.make(false);
  const lastLoggedDownloadMilestoneRef = yield* Ref.make(-1);
  const notAppliedVersionRef = yield* Ref.make(Option.none<string>());
  let previousInstallTarget: string | undefined;
  const downloadedFileRef = yield* Ref.make(
    Option.none<{ readonly path: string; readonly hashes: ReadonlyArray<string> }>(),
  );
  // The release a track switch's database check cleared. A build crosses to another track only
  // through such a switch, and never below that release: version order alone cannot tell whether
  // a Stable knows a Nightly's migrations.
  const releaseFloorRef = yield* Ref.make(Option.none<string>());
  const autoInstallPath = environment.path.join(
    environment.stateDir,
    "desktop-update-schedule.json",
  );
  const rolloutPath = environment.path.join(environment.stateDir, "desktop-update-rollout");
  const rejectedVersionPath = environment.path.join(
    environment.stateDir,
    "desktop-update-rejected",
  );
  let rolloutBucket = 100;
  let autoInstallRecord: AutoInstallRecord | undefined;
  let currentFeed: string | undefined;
  let automaticUpdatesChanged = false;
  let updatedVersion: string | undefined;
  let rejectedVersion: string | undefined;
  let updateBytes = 0;
  let wakeGeneration = 0;
  let checkedWakeGeneration = 0;
  let activeRecording = Effect.succeed(false);
  let scheduleBlockers: NonNullable<NonNullable<DesktopUpdateState["schedule"]>["blockers"]> = [];
  // The schedule is looked at every few seconds, so a longer gap means that the computer slept.
  let lastLookAt: number | undefined;
  let awakeSince = 0;
  // The last moment that something else than the time held back an install while nobody was there.
  let blockedAt = 0;
  let countdownUnseen = true;
  let workOutlastedCountdown = false;
  let gapCountdown = false;
  let awayInstallAt: number | undefined;
  let mandatoryShown = false;
  let nextMandatoryDownloadAt = 0;
  let meteredDownload = false;
  let savedWaited = 0;
  const scheduleMutex = yield* Semaphore.make(1);
  const updateStateRef = yield* Ref.make<DesktopUpdateState>(
    createInitialDesktopUpdateState(
      environment.appVersion,
      environment.runtimeInfo,
      environment.defaultDesktopSettings.updateChannel,
    ),
  );

  const stateChanges = yield* PubSub.sliding<DesktopUpdateState>(16);
  // Serialize writes and publishes against subscription so snapshots cannot overlap the first change.
  const stateMutex = yield* Semaphore.make(1);

  const managedInstalls = {
    off: policy.mode === "off",
    holdVersion: policy.holdVersion,
    window: policy.installWindow,
  };
  const isMandatoryNow = Effect.gen(function* () {
    const record = autoInstallRecord;
    const state = yield* Ref.get(updateStateRef);
    return (
      record !== undefined &&
      record.withdrawn !== true &&
      record.version === state.availableVersion &&
      (state.enabled || state.status === "manual") &&
      isMandatory({
        now: DateTime.toEpochMillis(yield* DateTime.now),
        availableAt: record.availableAt,
        version: record.version,
        managed: managedInstalls,
      })
    );
  });

  const getState = Effect.gen(function* () {
    const mandatory = yield* isMandatoryNow;
    const state = yield* Ref.get(updateStateRef);
    const waiting = yield* SubscriptionRef.get(waitingSwitch.state);
    const saved = autoInstallRecord;
    const belowMinimum =
      saved?.minimumVersion !== undefined &&
      compareSemverVersions(environment.appVersion, saved.minimumVersion) < 0;
    const record = saved?.version === state.availableVersion || belowMinimum ? saved : undefined;
    const countdownUntil = record?.countdownAt ?? awayInstallAt;
    return {
      ...state,
      ...(Option.isSome(waiting) ? { waiting: waiting.value } : {}),
      ...(automaticUpdatesChanged ? { automaticUpdatesChanged } : {}),
      ...(updatedVersion === undefined ? {} : { updatedVersion }),
      ...(rejectedVersion === undefined ? {} : { rejectedVersion }),
      ...(record === undefined || (!state.enabled && state.status !== "manual")
        ? {}
        : {
            schedule: {
              ...(record.postponeUntil === undefined
                ? {}
                : { postponeUntil: record.postponeUntil }),
              ...(countdownUntil === undefined ? {} : { countdownUntil }),
              ...(record.requiredOfferedAt === undefined
                ? {}
                : { required: true, requiredVersion: record.version }),
              ...(record.reason === undefined ? {} : { reason: record.reason }),
              ...(belowMinimum ? { belowMinimum: true } : {}),
              ...(mandatory
                ? {
                    mandatory,
                    ...(state.enabled ? { endsWorkAt: endsWorkAt(record.availableAt) } : {}),
                    ...(meteredDownload && state.status === "downloading" ? { metered: true } : {}),
                  }
                : {}),
              ...(scheduleBlockers.length === 0 ? {} : { blockers: scheduleBlockers }),
            },
          }),
    };
  });

  const emitState = getState.pipe(
    Effect.flatMap((state) => electronWindow.sendAll(IpcChannels.UPDATE_STATE_CHANNEL, state)),
  );

  const setStateLocked = (state: DesktopUpdateState) =>
    Ref.set(updateStateRef, state).pipe(Effect.andThen(PubSub.publish(stateChanges, state)));

  const setState = (state: DesktopUpdateState): Effect.Effect<void> =>
    stateMutex.withPermits(1)(setStateLocked(state)).pipe(Effect.andThen(emitState));

  const updateState = (
    f: (state: DesktopUpdateState) => DesktopUpdateState,
  ): Effect.Effect<DesktopUpdateState> =>
    Ref.get(updateStateRef).pipe(
      Effect.flatMap((state) => {
        const nextState = f(state);
        return setState(nextState).pipe(Effect.as(nextState));
      }),
    );

  const appUpdateYmlConfig = yield* fileSystem
    .readFileString(environment.appUpdateYmlPath, "utf-8")
    .pipe(
      Effect.option,
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.succeed(Option.none<AppUpdateYmlConfig>()),
          onSome: parseAppUpdateYml,
        }),
      ),
    );

  const releasePolicyPublicKey =
    getBuildReleasePolicyPublicKey() ??
    Option.getOrUndefined(appUpdateYmlConfig)?.releasePolicyPublicKey;
  const persistAutoInstall = (record: AutoInstallRecord) =>
    encodeAutoInstallRecord(record).pipe(
      Effect.flatMap((body) => fileSystem.writeFileString(`${autoInstallPath}.tmp`, body)),
      Effect.andThen(fileSystem.rename(`${autoInstallPath}.tmp`, autoInstallPath)),
      Effect.catch(() => logUpdaterWarning("Could not save the update schedule.")),
    );

  const getRolloutBucket = fileSystem.readFileString(rolloutPath).pipe(
    Effect.map((seed) => releaseRolloutBucket(seed.trim())),
    Effect.catch(() =>
      Effect.gen(function* () {
        const seed = yield* random.uuidV4();
        yield* fileSystem.writeFileString(rolloutPath, seed, { flag: "wx" }).pipe(Effect.ignore);
        return yield* fileSystem.readFileString(rolloutPath).pipe(
          Effect.map((saved) => releaseRolloutBucket(saved.trim())),
          Effect.orElseSucceed(() => 100),
        );
      }),
    ),
  );

  const hasDebMarker =
    environment.platform === "linux" && environment.isPackaged
      ? yield* fileSystem
          .readFileString(environment.path.join(environment.resourcesPath, "package-type"))
          .pipe(
            Effect.map((packageType) => packageType.trim() === "deb"),
            Effect.orElseSucceed(() => false),
          )
      : false;

  const isFoxPackage = hasDebMarker
    ? yield* dpkgOwnsExecutable()
    : Option.isSome(config.appImagePath);

  const officialFeed = Option.exists(
    appUpdateYmlConfig,
    (feed) =>
      feed.provider === "github" && `${feed.owner}/${feed.repo}` === FOX_RELEASES_REPOSITORY,
  );
  // Only a build made with --mock-updates has such a feed.
  const mockFeed = Option.exists(
    appUpdateYmlConfig,
    (feed) => feed.provider === "generic" && feed.url?.startsWith("http://localhost:") === true,
  );
  const userId = yield* HostProcess.UserId;
  // AUR also unpacks AppImages. Leave system-owned copies to their package manager.
  const isOwnExtractedAppImage =
    !hasDebMarker &&
    userId !== undefined &&
    userId !== 0 &&
    (yield* fileSystem.stat(environment.path.join(environment.resourcesPath, "..", "AppRun")).pipe(
      Effect.map((info) => info.type === "File" && Option.contains(info.uid, userId)),
      Effect.orElseSucceed(() => false),
    ));
  // Linux packages carry no signature, so Fox only names a new version there.
  const manualInstall =
    environment.platform === "linux" &&
    environment.isPackaged &&
    (officialFeed || mockFeed) &&
    policy.feedUrl === undefined &&
    (isFoxPackage || isOwnExtractedAppImage);

  const resolveDisabledReason = Effect.sync(() => {
    return Option.fromNullishOr(
      getAutoUpdateDisabledReason({
        policy,
        isDevelopment: environment.isDevelopment,
        isPackaged: environment.isPackaged,
        platform: environment.platform,
        manualInstall,
        disabledByEnv: config.disableAutoUpdate,
        published,
        hasUpdateFeedConfig: Option.isSome(appUpdateYmlConfig) || policy.feedUrl !== undefined,
      }),
    );
  });

  // Without nightly, an install on that channel stays put until its user picks stable: moving it
  // silently would be a downgrade nobody asked for, and checking nightly would break the policy.
  const channelBlockedReason = (channel: DesktopUpdateChannel): Option.Option<string> =>
    channel === "nightly" && !policy.allowNightly
      ? Option.some(
          `${policy.message ?? "Nightly updates are turned off on this machine."} Switch to the stable channel to keep getting updates.`,
        )
      : Option.none();

  const offerable = (version: string, state: DesktopUpdateState) =>
    Ref.get(releaseFloorRef).pipe(
      Effect.map((floor) => {
        if (version === rejectedVersion) return false;
        if (policy.holdVersion !== undefined && version !== policy.holdVersion) return false;
        if (desktopUpdateChannelOf(version) !== state.channel) return false;
        if (isBetaVersion(version) && state.beta !== true) return false;
        if (Option.isSome(floor) && compareSemverVersions(version, floor.value) < 0) return false;
        // Manual checks follow the saved track without a reinstall or a downgrade.
        if (manualInstall) return compareSemverVersions(version, environment.appVersion) > 0;
        return (
          Option.isSome(floor) || desktopUpdateChannelOf(environment.appVersion) === state.channel
        );
      }),
    );

  // An automatic install on another track needs a release floor from a guarded switch.
  // A track the policy blocks is never named as the one to switch to.
  const noOfferState = (state: DesktopUpdateState, checkedAt: string) =>
    Effect.map(Ref.get(releaseFloorRef), (floor) => {
      const buildChannel = desktopUpdateChannelOf(environment.appVersion);
      if (manualInstall || Option.isSome(floor) || buildChannel === state.channel) {
        return reduceDesktopUpdateStateOnNoUpdate(state, checkedAt);
      }
      const blocked = channelBlockedReason(buildChannel);
      if (Option.isSome(blocked)) {
        return reduceDesktopUpdateStateOnCheckFailure(state, blocked.value, checkedAt);
      }
      return reduceDesktopUpdateStateOnCheckFailure(
        state,
        trackMismatchMessage(buildChannel, state.channel),
        checkedAt,
        { buildChannel },
      );
    });

  const resolveStateDisabledReason = (channel: DesktopUpdateChannel) =>
    resolveDisabledReason.pipe(Effect.map(Option.orElse(() => channelBlockedReason(channel))));

  const activeUpdateAction = Ref.get(activeUpdateActionRef);

  const tryStartUpdateAction = (action: UpdateAction): Effect.Effect<boolean> =>
    Ref.modify(activeUpdateActionRef, (activeAction) =>
      Option.isSome(activeAction) ? [false, activeAction] : [true, Option.some(action)],
    );

  const tryStartChannelChange = Ref.modify(activeUpdateActionRef, (activeAction) =>
    Option.isSome(activeAction)
      ? [activeAction, activeAction]
      : [Option.none<UpdateAction>(), Option.some<UpdateAction>("channel")],
  );

  const finishUpdateAction = (action: UpdateAction): Effect.Effect<void> =>
    Ref.modify(activeUpdateActionRef, (activeAction) => {
      const finished = Option.isSome(activeAction) && activeAction.value === action;
      return [finished, finished ? Option.none() : activeAction] as const;
    }).pipe(
      Effect.flatMap((finished) =>
        finished ? PubSub.publish(finishedUpdateActions, action).pipe(Effect.asVoid) : Effect.void,
      ),
    );

  // Re-runs admit after each finished action, so a caller waiting on a check decides on its result.
  const admitAfterCheck = Effect.fn("desktop.updates.admitAfterCheck")(function* (
    admit: Effect.Effect<"admitted" | "refused" | "wait-for-check">,
  ) {
    const actionCompletions = yield* PubSub.subscribe(finishedUpdateActions);
    let admission = yield* stateMutex.withPermits(1)(admit);
    while (admission === "wait-for-check") {
      const finishedAction = yield* PubSub.take(actionCompletions).pipe(
        Effect.timeoutOption(UPDATE_CHECK_WAIT),
      );
      admission = Option.isNone(finishedAction)
        ? "refused"
        : yield* stateMutex.withPermits(1)(admit);
    }
    return admission;
  });

  const applyAutoUpdaterChannel = Effect.fn("desktop.updates.applyAutoUpdaterChannel")(function* (
    channel: DesktopUpdateChannel,
  ) {
    yield* Effect.annotateCurrentSpan({ channel });
    // An administrator's mirror has one feed file, named after the track.
    const followsBeta =
      channel === "latest" &&
      policy.feedUrl === undefined &&
      (yield* desktopSettings.get).betaUpdates === true;
    const allowsPrerelease = channel === "nightly" || followsBeta;
    currentFeed = followsBeta ? "beta" : channel;
    yield* electronUpdater.setChannel(currentFeed);
    yield* electronUpdater.setAllowPrerelease(allowsPrerelease);
    // An older build can lack migrations this one ran. Only checks for a track switch may offer
    // one.
    yield* electronUpdater.setAllowDowngrade(false);
    yield* electronUpdater.setFullChangelog(allowsPrerelease);
    yield* logUpdaterInfo("using update channel", {
      channel,
      allowPrerelease: allowsPrerelease,
      fullChangelog: allowsPrerelease,
    });
  });

  // The flag is shared updater state, so callers flip it only while holding a reservation.
  const runUpdaterCheck = Effect.fn("desktop.updates.runUpdaterCheck")(function* (
    allowDowngrade: boolean,
  ) {
    const restoreDowngrade = yield* electronUpdater.allowDowngrade;
    if (allowDowngrade && !manualInstall) yield* electronUpdater.setAllowDowngrade(true);
    return yield* electronUpdater
      .checkForUpdates(manualInstall)
      .pipe(
        Effect.ensuring(electronUpdater.setAllowDowngrade(restoreDowngrade).pipe(Effect.ignore)),
      );
  });

  const checkForUpdates = Effect.fn("desktop.updates.checkForUpdates")(function* (
    reason: string,
    actionReservation: "acquire" | "held" = "acquire",
    allowDowngrade = false,
  ) {
    yield* Effect.annotateCurrentSpan({ reason });
    if (yield* Ref.get(desktopState.quitting)) return false;
    if (!(yield* Ref.get(updaterConfiguredRef))) return false;

    const state = yield* Ref.get(updateStateRef);
    // A configured updater is disabled only by a channel the managed policy blocks.
    if (state.status === "disabled") return false;
    if (state.status === "downloading") {
      yield* logUpdaterInfo("skipping update check while update is active", {
        reason,
        status: state.status,
      });
      return false;
    }

    if (actionReservation === "acquire" && !(yield* tryStartUpdateAction("check"))) {
      yield* logUpdaterInfo("skipping update check while another update action runs", { reason });
      return false;
    }

    const check = Effect.gen(function* () {
      // An offer stays on screen while re-checking, so finding it again changes nothing.
      if (!isOffered(state)) {
        yield* setState(reduceDesktopUpdateStateOnCheckStart(state, yield* currentIsoTimestamp));
      }
      yield* logUpdaterInfo("checking for updates", { reason });

      // The release a guarded switch cleared stays on offer until this build leaves its track.
      const switchPending =
        state.channel !== desktopUpdateChannelOf(environment.appVersion) &&
        Option.isSome(yield* Ref.get(releaseFloorRef));
      return yield* runUpdaterCheck(allowDowngrade || switchPending).pipe(
        Effect.andThen(Ref.set(lastCheckFailedRef, false)),
        Effect.as(true),
        Effect.catchTags({
          ElectronUpdaterCheckForUpdatesError: Effect.fn(
            "desktop.updates.handleCheckForUpdatesFailure",
          )(function* (error) {
            const failedAt = yield* currentIsoTimestamp;
            if (isMissingRelease(error.cause)) {
              yield* Ref.set(lastCheckFailedRef, false);
              yield* logUpdaterInfo("the newest release has nothing for this system");
              yield* updateState((current) =>
                reduceDesktopUpdateStateOnNoUpdate(current, failedAt),
              );
              return true;
            }
            yield* Ref.set(lastCheckFailedRef, true);
            yield* updateState((current) =>
              // A failed check does not withdraw the offer an earlier check found.
              current.status === "available" || current.status === "manual"
                ? { ...current, checkedAt: failedAt }
                : isBackgroundCheck(reason)
                  ? state
                  : reduceDesktopUpdateStateOnCheckFailure(current, error.message, failedAt),
            );
            yield* logUpdaterError(error.message, {
              errorTag: error._tag,
              cause: describeUpdateErrorCause(error.cause),
              channel: error.channel,
            });
            return true;
          }),
        }),
      );
    });

    return yield* actionReservation === "held"
      ? check
      : check.pipe(
          Effect.onInterrupt(() => setState(state)),
          Effect.ensuring(finishUpdateAction("check")),
        );
  });

  const failDownload = Effect.fn("desktop.updates.failDownload")(function* (message: string) {
    yield* updateState((current) => reduceDesktopUpdateStateOnDownloadFailure(current, message));
    yield* logUpdaterWarning(message);
  });

  const updateRestartMarkerDir = environment.path.join(environment.baseDir, "runtime");

  const updateDownloadAttempts = Effect.fn("desktop.updates.updateDownloadAttempts")(
    function* (path: string, version: string, action: "background" | "explicit" | "complete") {
      const attempts = yield* fileSystem.readFileString(path).pipe(
        Effect.map(decodeDownloadAttempts),
        Effect.catchIf(
          (error) => error.reason._tag === "NotFound",
          () => Effect.succeedNone,
        ),
        Effect.map(Option.getOrElse(() => [])),
      );
      const previous = attempts.find((attempt) => attempt.version === version);
      const remaining = attempts.filter((attempt) => attempt.version !== version);
      if (action !== "complete") {
        const now = DateTime.toEpochMillis(yield* DateTime.now);
        const mandatory = yield* isMandatoryNow;
        const retryAt =
          previous &&
          previous.retryAt -
            (mandatory ? downloadRetryDelayMs(previous.failures) - MANDATORY_RETRY : 0);
        if (action === "background" && retryAt !== undefined && now < retryAt) return false;
        // A lagging mirror can alternate between failed offers. Each one keeps its own waits.
        const failures = (previous?.failures ?? 0) + 1;
        remaining.unshift({ version, retryAt: now + downloadRetryDelayMs(failures), failures });
      }
      if (remaining.length === 0) {
        yield* fileSystem.remove(path, { force: true });
        return true;
      }
      yield* fileSystem.makeDirectory(updateRestartMarkerDir, { recursive: true });
      const contents = yield* encodeDownloadAttempts(remaining.slice(0, DOWNLOAD_HISTORY_LIMIT));
      yield* fileSystem.writeFileString(`${path}.tmp`, contents);
      yield* fileSystem.rename(`${path}.tmp`, path);
      return true;
    },
    (effect) =>
      effect.pipe(
        Effect.catch((error) =>
          logUpdaterWarning("Could not track the update download.", { errorTag: error._tag }).pipe(
            Effect.as(false),
          ),
        ),
      ),
  );

  // A poll already checked the feed. Only explicit downloads and missing-file recovery refresh it.
  const downloadAvailableUpdate = Effect.fn("desktop.updates.downloadAvailableUpdate")(function* (
    source: "background" | "explicit",
    minimumVersion?: string,
  ) {
    const admission = yield* Effect.scoped(
      admitAfterCheck(
        Effect.gen(function* () {
          const state = yield* Ref.get(updateStateRef);
          if (
            !state.enabled ||
            !(yield* Ref.get(updaterConfiguredRef)) ||
            state.status !== "available"
          ) {
            return "refused" as const;
          }
          const activeAction = yield* Ref.get(activeUpdateActionRef);
          if (Option.isSome(activeAction)) {
            return activeAction.value === "check"
              ? ("wait-for-check" as const)
              : ("refused" as const);
          }
          return (yield* tryStartUpdateAction("download"))
            ? ("admitted" as const)
            : ("refused" as const);
        }),
      ),
    );
    if (admission === "refused") {
      return { accepted: false, completed: false };
    }

    const offered = yield* Ref.get(updateStateRef);
    let state = offered;
    return yield* Effect.gen(function* () {
      if (source === "explicit") {
        // electron-updater downloads what its last check found, which can be hours old.
        yield* logUpdaterInfo("checking for updates", { reason: "download" });
        const checked = yield* runUpdaterCheck(
          offered.channel !== desktopUpdateChannelOf(environment.appVersion),
        ).pipe(
          Effect.as(true),
          // A failed check keeps electron-updater's earlier result, so the known offer still downloads.
          Effect.catchTags({
            ElectronUpdaterCheckForUpdatesError: (error) =>
              logUpdaterWarning(error.message, {
                errorTag: error._tag,
                cause: describeUpdateErrorCause(error.cause),
              }).pipe(Effect.as(false)),
          }),
        );
        // That earlier result can be older than the version a recovery must restore.
        if (!checked && minimumVersion !== undefined) {
          yield* failDownload(`Could not check for ${minimumVersion} again.`);
          return { accepted: true, completed: false };
        }
      }
      state = yield* Ref.get(updateStateRef);
      if (
        minimumVersion !== undefined &&
        (state.status !== "available" ||
          state.availableVersion === null ||
          compareSemverVersions(state.availableVersion, minimumVersion) < 0)
      ) {
        yield* failDownload(`The update feed no longer offers ${minimumVersion}.`);
        return { accepted: true, completed: false };
      }
      if (state.status !== "available" || state.availableVersion === null) {
        return { accepted: true, completed: false };
      }
      if (updateBytes > 0) {
        const cache = getAppCacheDir();
        const disk = yield* Effect.result(
          fileSystem
            .makeDirectory(cache, { recursive: true })
            .pipe(Effect.andThen(checkDesktopUpdateDiskSpace(cache, updateBytes * 2))),
        );
        if (disk._tag === "Failure") {
          yield* failDownload(disk.failure.message);
          return { accepted: true, completed: false };
        }
      }
      const attemptPath = environment.path.join(
        updateRestartMarkerDir,
        `desktop-update-download-${state.channel}`,
      );
      // Record before transferring bytes. A quit or crash can skip every failure handler.
      const recorded = yield* updateDownloadAttempts(attemptPath, state.availableVersion, source);
      if (!recorded && source === "background") {
        return { accepted: false, completed: false };
      }
      yield* setState(reduceDesktopUpdateStateOnDownloadStart(state));
      yield* electronUpdater.setDisableDifferentialDownload(
        isArm64HostRunningIntelBuild(environment.runtimeInfo),
      );
      yield* logUpdaterInfo("downloading update");
      yield* electronUpdater.downloadUpdate;
      // A later launch can let electron-updater validate and reuse its completed cache entry.
      yield* updateDownloadAttempts(attemptPath, state.availableVersion, "complete");
      return { accepted: true, completed: true };
    }).pipe(
      Effect.catchTags({
        ElectronUpdaterDownloadUpdateError: Effect.fn("desktop.updates.handleDownloadFailure")(
          function* (error) {
            const cause = describeUpdateErrorCause(error.cause);
            yield* updateState((current) =>
              reduceDesktopUpdateStateOnDownloadFailure(current, `${error.message} ${cause}`),
            );
            yield* logUpdaterError(error.message, {
              errorTag: error._tag,
              cause,
              channel: error.channel,
            });
            return { accepted: true, completed: false };
          },
        ),
      }),
      Effect.onInterrupt(() =>
        updateState((current) => (current.status === "downloading" ? state : current)).pipe(
          Effect.asVoid,
        ),
      ),
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) {
          return Effect.failCause(cause);
        }
        const error = new DesktopUpdateUnexpectedActionError({ action: "download", cause });
        return Effect.gen(function* () {
          yield* updateState((current) =>
            reduceDesktopUpdateStateOnDownloadFailure(current, error.message),
          );
          yield* logUpdaterError(error.message, {
            errorTag: error._tag,
            cause: describeUpdateErrorCause(error.cause),
            action: error.action,
          });
          return { accepted: true, completed: false };
        });
      }),
      Effect.ensuring(finishUpdateAction("download")),
    );
  });

  const updateRestartMarkerPath = environment.path.join(
    updateRestartMarkerDir,
    DESKTOP_UPDATE_RESTART_MARKER_FILE,
  );
  const writeUpdateRestartMarker = fileSystem
    .makeDirectory(updateRestartMarkerDir, { recursive: true })
    .pipe(
      Effect.andThen(fileSystem.writeFileString(updateRestartMarkerPath, "")),
      Effect.catch((error) =>
        logUpdaterWarning("Could not write the update restart marker.", { errorTag: error._tag }),
      ),
    );

  const updateInProgressMarkerPath = environment.path.join(
    updateRestartMarkerDir,
    DESKTOP_UPDATE_IN_PROGRESS_MARKER_FILE,
  );
  const encodeUpdateMarker = Schema.encodeEffect(
    Schema.fromJsonString(Schema.Struct({ startedAt: Schema.Number, expiresAt: Schema.Number })),
  );
  const updateInProgressTempPath = `${updateInProgressMarkerPath}.tmp`;
  const writeUpdateInProgressMarker = Effect.gen(function* () {
    const startedAt = DateTime.toEpochMillis(yield* DateTime.now);
    const contents = yield* encodeUpdateMarker({
      startedAt,
      expiresAt: startedAt + DESKTOP_UPDATE_IN_PROGRESS_TTL_MS,
    });
    yield* fileSystem.writeFileString(updateInProgressTempPath, contents);
    yield* fileSystem.rename(updateInProgressTempPath, updateInProgressMarkerPath);
  }).pipe(
    Effect.ensuring(
      fileSystem.remove(updateInProgressTempPath, { force: true }).pipe(Effect.ignore),
    ),
    Effect.catch((error) =>
      logUpdaterWarning("Could not write the update-in-progress marker.", { errorTag: error._tag }),
    ),
  );
  // Squirrel.Mac renames the .app to match the update's executable, which differs per channel and
  // label, then relaunches from the old path and fails. Its installer rereads this file after quit.
  const keepMacAppName = Effect.gen(function* () {
    const statePath = environment.path.join(
      environment.homeDirectory,
      "Library/Caches",
      `${environment.appUserModelId}.ShipIt`,
      "ShipItState.plist",
    );
    const tempPath = `${statePath}.t3.tmp`;
    const state = yield* fileSystem
      .readFileString(statePath)
      .pipe(Effect.flatMap(decodeSquirrelInstallState));
    const contents = yield* encodeSquirrelInstallState({ ...state, useUpdateBundleName: false });
    yield* fileSystem
      .writeFileString(tempPath, contents)
      .pipe(
        Effect.andThen(fileSystem.rename(tempPath, statePath)),
        Effect.ensuring(fileSystem.remove(tempPath, { force: true }).pipe(Effect.ignore)),
      );
  }).pipe(
    Effect.catch((error) =>
      logUpdaterWarning("Could not keep the installed macOS app name.", { errorTag: error._tag }),
    ),
  );
  const removeUpdateInProgressMarker = fileSystem
    .remove(updateInProgressMarkerPath, { force: true })
    .pipe(Effect.ignore);

  // Failed or interrupted installs leave no replacement backend; later quits must release the tunnel.
  const removeUpdateRestartMarker = fileSystem
    .remove(updateRestartMarkerPath, { force: true })
    .pipe(Effect.ignore);

  const installRecordPath = environment.path.join(
    updateRestartMarkerDir,
    DESKTOP_UPDATE_INSTALL_RECORD_FILE,
  );
  const writeInstallRecord = (targetVersion: string) =>
    DateTime.now.pipe(
      Effect.flatMap((now) =>
        encodeInstallRecord({
          fromVersion: environment.appVersion,
          targetVersion,
          startedAt: DateTime.toEpochMillis(now),
        }),
      ),
      Effect.flatMap((text) => fileSystem.writeFileString(installRecordPath, text)),
      Effect.catch((error) =>
        logUpdaterWarning("Could not record the update install.", { errorTag: error._tag }),
      ),
    );
  const removeInstallRecord = fileSystem
    .remove(installRecordPath, { force: true })
    .pipe(Effect.ignore);

  const readNotAppliedInstall = Effect.gen(function* () {
    const record = yield* fileSystem
      .readFileString(installRecordPath)
      .pipe(Effect.flatMap(decodeInstallRecord), Effect.option);
    const version = Option.flatMap(record, (value) =>
      Option.fromNullishOr(resolveNotAppliedInstallVersion(value, environment.appVersion)),
    );
    if (Option.isNone(record) || Option.isNone(version)) {
      return { version, pendingMs: 0 };
    }
    const { startedAt } = record.value;
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const pendingMs =
      startedAt === undefined || !Number.isFinite(startedAt)
        ? 0
        : Math.min(INSTALL_APPLY_GRACE_MS, Math.max(0, startedAt + INSTALL_APPLY_GRACE_MS - now));
    return { version, pendingMs };
  });
  const flagNotAppliedInstall = (version: string) =>
    Ref.set(notAppliedVersionRef, Option.some(version)).pipe(
      Effect.andThen(
        logUpdaterWarning("the last update install did not apply", {
          version: environment.appVersion,
          targetVersion: version,
        }),
      ),
    );

  const baseUpdateState = (channel: DesktopUpdateChannel, disabledReason: Option.Option<string>) =>
    Effect.all([Ref.get(notAppliedVersionRef), desktopSettings.get]).pipe(
      Effect.map(([notAppliedVersion, { automaticUpdates, installPreference, betaUpdates }]) => ({
        ...createBaseUpdateState(channel, disabledReason, manualInstall, environment),
        automatic: automaticUpdates,
        installPreference: installPreference ?? "away",
        beta: betaUpdates === true,
        // Callers fall back to the channel's reason only when nothing else turns updates off.
        ...(Option.isSome(disabledReason) &&
        disabledReason.value === Option.getOrUndefined(channelBlockedReason(channel))
          ? { channelBlockedByPolicy: true as const }
          : {}),
        ...Option.match(notAppliedVersion, {
          onNone: () => ({}),
          onSome: (version) => ({ notAppliedVersion: version }),
        }),
      })),
    );

  const resetInstallAction = Effect.all(
    [
      finishUpdateAction("install"),
      Ref.set(desktopState.quitting, false),
      Ref.set(installRunningBackendsRef, []),
      removeUpdateRestartMarker,
      removeUpdateInProgressMarker,
      removeInstallRecord,
    ],
    { discard: true },
  );

  const recoverFailedInstall = Effect.fn("desktop.updates.recoverFailedInstall")(function* (
    message: string,
  ) {
    const ownsRecovery = yield* Ref.modify(activeUpdateActionRef, (activeAction) =>
      Option.isSome(activeAction) && activeAction.value === "install"
        ? ([true, Option.some<UpdateAction>("install-recovery")] as const)
        : ([false, activeAction] as const),
    );
    if (!ownsRecovery) return;

    yield* Ref.set(desktopState.quitting, false);
    yield* removeUpdateRestartMarker;
    yield* removeUpdateInProgressMarker;
    yield* removeInstallRecord;
    yield* Effect.gen(function* () {
      const runningInstances = yield* Ref.getAndSet(installRunningBackendsRef, []);
      const instances = (yield* pool.list).filter((instance) =>
        runningInstances.includes(instance),
      );
      const restartExit = yield* Effect.forEach(instances, (instance) => instance.start, {
        concurrency: "unbounded",
        discard: true,
      }).pipe(Effect.exit);
      yield* updateState((current) => reduceDesktopUpdateStateOnInstallFailure(current, message));
      if (Exit.isFailure(restartExit)) {
        yield* logUpdaterError("Desktop update install recovery could not restart every backend.");
      }
    }).pipe(
      Effect.catchCause(() =>
        logUpdaterError("Desktop update install recovery failed unexpectedly."),
      ),
      Effect.ensuring(finishUpdateAction("install-recovery")),
    );
  });

  let preparingInstall: { error: Option.Option<unknown> } | undefined;
  const installDownloadedUpdate = (
    expectedVersion: string | undefined,
    quit: QuitInstallSteps | undefined,
  ) =>
    Effect.scoped(
      Effect.gen(function* () {
        const admission = yield* admitAfterCheck(
          Effect.gen(function* () {
            const state = yield* Ref.get(updateStateRef);
            const activeAction = yield* Ref.get(activeUpdateActionRef);
            const hasExpectedDownload =
              state.downloadedVersion !== null &&
              (expectedVersion === undefined || state.downloadedVersion === expectedVersion);
            if (
              (yield* Ref.get(desktopState.quitting)) ||
              !(yield* Ref.get(updaterConfiguredRef)) ||
              !state.enabled ||
              !hasExpectedDownload
            ) {
              return "refused" as const;
            }
            if (Option.isSome(activeAction)) {
              return activeAction.value === "check"
                ? ("wait-for-check" as const)
                : ("refused" as const);
            }
            const hasInstallableDownload =
              state.status === "downloaded" ||
              (state.status === "error" &&
                (state.errorContext === null || state.errorContext === "install"));
            if (!hasInstallableDownload) return "refused" as const;
            return (yield* tryStartUpdateAction("install"))
              ? ("admitted" as const)
              : ("refused" as const);
          }),
        );
        if (admission === "refused") {
          return { accepted: false, completed: false, failed: false };
        }

        yield* Ref.set(desktopState.quitting, true);
        yield* Ref.set(installRunningBackendsRef, []);

        return yield* Effect.gen(function* () {
          const target = (yield* Ref.get(updateStateRef)).downloadedVersion;
          if (target !== null) {
            const backup = yield* Effect.result(
              saveDesktopUpdateBackup(environment.stateDir, environment.appVersion, target),
            );
            if (backup._tag === "Failure") {
              yield* updateState((state) =>
                reduceDesktopUpdateStateOnInstallFailure(state, backup.failure.message),
              );
              yield* resetInstallAction;
              return { accepted: true, completed: false, failed: true };
            }
          }
          // After a quit, only what the person chose to keep goes on.
          if (quit === undefined) yield* writeUpdateRestartMarker;
          yield* writeUpdateInProgressMarker;
          const state = yield* Ref.get(updateStateRef);
          if (state.downloadedVersion !== null) {
            if (state.message !== null || state.errorContext !== null) {
              yield* setState(
                reduceDesktopUpdateStateOnDownloadComplete(state, state.downloadedVersion),
              );
            }
            yield* writeInstallRecord(state.downloadedVersion);
          }
          // Stop pooled backends and SSH tunnels before quitAndInstall can outrun their scope finalizers.
          const instances = yield* pool.list;
          // stop clears desiredRunning, so retain the recovery set beforehand.
          const runningInstances = yield* Effect.filter(instances, (instance) =>
            instance.snapshot.pipe(Effect.map((snapshot) => snapshot.desiredRunning)),
          );
          yield* Ref.set(installRunningBackendsRef, runningInstances);
          if (quit !== undefined) yield* quit.beforeStop;
          // Finish stopping the backends even when native staging fails. Recovery restarts them.
          const preparation = { error: Option.none<unknown>() };
          preparingInstall = preparation;
          const [prepared] = yield* Effect.all(
            [
              Effect.exit(electronUpdater.prepareInstall),
              Effect.forEach(
                instances,
                (instance) =>
                  instance.stop({ timeout: DesktopBackendManager.BACKEND_QUIT_STOP_TIMEOUT }),
                { concurrency: "unbounded" },
              ),
              sshEnvironment.closeAllTunnels,
            ],
            { concurrency: "unbounded" },
          ).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                preparingInstall = undefined;
              }),
            ),
          );
          yield* prepared;
          if (Option.isSome(preparation.error)) {
            yield* handleUpdaterError(preparation.error.value);
            return { accepted: true, completed: false, failed: true };
          }
          if (environment.platform === "darwin") yield* keepMacAppName;
          if (quit !== undefined) yield* quit.afterStop;
          yield* electronUpdater.quitAndInstall({
            isSilent: true,
            isForceRunAfter: quit === undefined,
          });
          return { accepted: true, completed: false, failed: false };
        }).pipe(
          Effect.catchTags({
            ElectronUpdaterQuitAndInstallError: Effect.fn("desktop.updates.handleInstallFailure")(
              function* (error) {
                const cause = describeUpdateErrorCause(error.cause);
                yield* recoverFailedInstall(`${error.message} ${cause}`);
                yield* logUpdaterError(error.message, {
                  errorTag: error._tag,
                  cause,
                  channel: error.channel,
                  isSilent: error.isSilent,
                  isForceRunAfter: error.isForceRunAfter,
                });
                return { accepted: true, completed: false, failed: true };
              },
            ),
          }),
          Effect.onInterrupt(() => resetInstallAction),
          Effect.catchCause((cause) =>
            Effect.gen(function* () {
              if (Cause.hasInterruptsOnly(cause)) {
                return yield* Effect.failCause(cause);
              }
              const error = new DesktopUpdateUnexpectedActionError({ action: "install", cause });
              yield* recoverFailedInstall(error.message);
              yield* logUpdaterError(error.message, {
                errorTag: error._tag,
                cause: describeUpdateErrorCause(error.cause),
                action: error.action,
              });
              return { accepted: true, completed: false, failed: true };
            }),
          ),
        );
      }),
    ).pipe(Effect.withSpan("desktop.updates.installDownloadedUpdate"));

  // The file waited on disk since its download, so compare it with the feed's hashes again.
  const downloadedFileLost = Ref.get(downloadedFileRef).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeed(false),
        onSome: Effect.fnUntraced(function* ({ path, hashes }) {
          if (!(yield* fileSystem.exists(path))) return true;
          if (hashes.length === 0 || hashes.includes(yield* sha512Of(path))) return false;
          yield* logUpdaterWarning("the downloaded update file has changed");
          yield* fileSystem.remove(path, { force: true });
          return true;
        }),
      }),
    ),
    Effect.orElseSucceed(() => true),
    Effect.provideContext(installCheckServices),
  );

  const wrongVersionInDownload = Effect.fn("desktop.updates.wrongVersionInDownload")(function* (
    version: string,
  ) {
    const file = yield* Ref.get(downloadedFileRef);
    if (environment.platform !== "darwin" || Option.isNone(file)) return null;
    const found = yield* versionInMacArchive(file.value.path).pipe(
      Effect.provideContext(installCheckServices),
    );
    return found === version ? null : (found ?? "?");
  });

  const refuseInstall = Effect.fn("desktop.updates.refuseInstall")(function* (
    reduce: (state: DesktopUpdateState) => DesktopUpdateState,
  ) {
    const state = yield* updateState(reduce);
    yield* logUpdaterWarning("the update was not installed", { reason: state.message });
    return { accepted: true, completed: false, failed: true, state };
  });

  const refuseUnlessReplaceable = Effect.gen(function* () {
    if (environment.platform !== "darwin") return null;
    if ((yield* Ref.get(updateStateRef)).downloadedVersion === null) return null;
    if (yield* canReplaceMacApp) return null;
    return yield* refuseInstall((state) =>
      reduceDesktopUpdateStateOnInstallFailure(
        state,
        m(msg("Move Fox to Applications to update.")),
      ),
    );
  }).pipe(Effect.provideContext(installCheckServices));

  const installWithExpectedVersion = Effect.fn("desktop.updates.install")(function* (
    expectedVersion?: string,
    quit?: QuitInstallSteps,
  ) {
    if (yield* Ref.get(desktopState.quitting)) {
      return {
        accepted: false,
        completed: false,
        failed: false,
        state: yield* Ref.get(updateStateRef),
      };
    }
    const refused = yield* refuseUnlessReplaceable;
    if (refused !== null) return refused;
    const retained = yield* Ref.get(updateStateRef);
    const retainedVersion = retained.downloadedVersion;
    const retainsExpectedDownload =
      retainedVersion !== null &&
      (expectedVersion === undefined || retainedVersion === expectedVersion);
    // A cache cleaner can delete the archive; Squirrel.Mac would then fail every install attempt.
    if (retainsExpectedDownload && (yield* downloadedFileLost)) {
      // The next start downloads it again; a quit must not wait for that.
      if (quit !== undefined) {
        return {
          accepted: false,
          completed: false,
          failed: false,
          state: yield* Ref.get(updateStateRef),
        };
      }
      const admission = yield* Effect.scoped(
        admitAfterCheck(
          Effect.gen(function* () {
            const current = yield* Ref.get(updateStateRef);
            if (current.downloadedVersion !== retainedVersion) {
              return "refused" as const;
            }
            const activeAction = yield* Ref.get(activeUpdateActionRef);
            if (Option.isSome(activeAction)) {
              return activeAction.value === "check"
                ? ("wait-for-check" as const)
                : ("refused" as const);
            }
            const nextState = reduceDesktopUpdateStateOnDownloadLost(current);
            yield* setStateLocked(nextState);
            return "admitted" as const;
          }),
        ),
      );
      if (admission === "refused") {
        return {
          accepted: false,
          completed: false,
          failed: false,
          state: yield* Ref.get(updateStateRef),
        };
      }
      yield* emitState;
      yield* logUpdaterWarning(
        "the downloaded update file is gone or changed; downloading it again",
        {
          version: retainedVersion,
        },
      );
      const download = yield* downloadAvailableUpdate("explicit", retainedVersion);
      if (!download.completed) {
        return {
          accepted: download.accepted,
          completed: false,
          failed: download.accepted,
          state: yield* Ref.get(updateStateRef),
        };
      }
    }
    const { downloadedVersion } = yield* Ref.get(updateStateRef);
    if (downloadedVersion !== null) {
      // A download that was changed twice is not a broken cache. Leave the running app alone.
      if (yield* downloadedFileLost) {
        return yield* refuseInstall((state) =>
          reduceDesktopUpdateStateOnDownloadFailure(
            reduceDesktopUpdateStateOnDownloadLost(state),
            m(msg("The downloaded update does not match its release.")),
          ),
        );
      }
      const found = yield* wrongVersionInDownload(downloadedVersion);
      if (found !== null) {
        return yield* refuseInstall((state) =>
          reduceDesktopUpdateStateOnDownloadFailure(
            reduceDesktopUpdateStateOnDownloadLost(state),
            m(msg`The update to ${{ version: downloadedVersion }} contains Fox ${{ found }}.`),
          ),
        );
      }
    }
    const result = yield* installDownloadedUpdate(
      expectedVersion ?? retainedVersion ?? undefined,
      quit,
    );
    return {
      accepted: result.accepted,
      completed: result.completed,
      failed: result.failed,
      state: yield* Ref.get(updateStateRef),
    };
  });

  // Installing stops this app's own servers, so it waits until nothing runs in them.
  const installWhenIdle = Effect.fn("desktop.updates.installWhenIdle")(function* (
    expectedVersion?: string,
  ) {
    let result: Effect.Success<ReturnType<typeof installWithExpectedVersion>> | undefined;
    const install = (version?: string) =>
      installWithExpectedVersion(version).pipe(
        Effect.map((installed) => {
          result = installed;
        }),
      );
    const refused = yield* refuseUnlessReplaceable;
    if (refused !== null) return refused;
    const { downloadedVersion } = yield* Ref.get(updateStateRef);
    const installable =
      downloadedVersion !== null &&
      (expectedVersion === undefined || expectedVersion === downloadedVersion);
    const first: IdleAttempt = installable
      ? yield* waitingSwitch.whileIdle(install(expectedVersion))
      : { outcome: "switched" };
    if (first.outcome === "switched") {
      return result ?? (yield* installWithExpectedVersion(expectedVersion));
    }
    const current = yield* SubscriptionRef.get(waitingSwitch.state);
    if (!Option.exists(current, ({ target }) => target === "app")) {
      yield* waitingSwitch
        .wait({
          target: "app",
          key: `app ${downloadedVersion}`,
          first,
          // A newer build can replace the download while this waits.
          attempt: waitingSwitch.whileIdle(install()),
          now: install(),
        })
        .pipe(Effect.forkIn(serviceScope, { startImmediately: true }));
      // The caller asks the person about the work that the returned state names.
      yield* SubscriptionRef.changes(waitingSwitch.state).pipe(
        Stream.filter(Option.exists(({ target }) => target === "app")),
        Stream.runHead,
      );
    }
    return { accepted: true, completed: false, failed: false, state: yield* getState };
  });

  const measureWait = Effect.fnUntraced(function* (now: number, watched: number | undefined) {
    const record = autoInstallRecord;
    if (record === undefined) return;
    const offer = measureOffer(
      { availableAt: record.availableAt, waited: record.waited ?? 0 },
      now,
      watched,
    );
    if (offer.waited !== record.waited || offer.availableAt !== record.availableAt) {
      autoInstallRecord = { ...record, ...offer };
      if (
        offer.availableAt !== record.availableAt ||
        Math.abs(offer.waited - savedWaited) >= SAVE_WAITED_EVERY_MS
      ) {
        savedWaited = offer.waited;
        yield* persistAutoInstall(autoInstallRecord);
      }
    }
    const mandatory = yield* isMandatoryNow;
    if (mandatory !== mandatoryShown) {
      mandatoryShown = mandatory;
      yield* emitState;
    }
  });

  const runAutomaticInstall = (quit?: QuitInstallSteps) =>
    scheduleMutex.withPermits(1)(
      Effect.gen(function* () {
        const quitting = quit !== undefined;
        const now = DateTime.toEpochMillis(yield* DateTime.now);
        if (!quitting) {
          const watched =
            lastLookAt === undefined || Math.abs(now - lastLookAt) > UNSEEN_GAP_MS
              ? undefined
              : now - lastLookAt;
          if (watched === undefined) {
            awakeSince = now;
            countdownUnseen = true;
          }
          yield* measureWait(now, watched);
          lastLookAt = now;
        }
        const state = yield* Ref.get(updateStateRef);
        const record = autoInstallRecord;
        if (
          record === undefined ||
          record.withdrawn === true ||
          state.availableVersion !== record.version ||
          checkedWakeGeneration !== wakeGeneration ||
          !state.enabled ||
          (yield* Ref.get(desktopState.quitting)) ||
          Option.isSome(yield* Ref.get(releaseFloorRef))
        )
          return false;

        const setCountdown = Effect.fnUntraced(function* (countdownAt: number | undefined) {
          const { countdownAt: _previous, ...rest } = autoInstallRecord ?? record;
          autoInstallRecord = { ...rest, ...(countdownAt === undefined ? {} : { countdownAt }) };
          yield* persistAutoInstall(autoInstallRecord);
          yield* emitState;
        });
        const mandatory = yield* isMandatoryNow;
        // The person decides about another try, until the update is mandatory.
        if (state.errorContext === "install" || state.notAppliedVersion === record.version) {
          const retryIn = (record.retryInstallAt ?? now) - now;
          if (!mandatory || (retryIn > 0 && retryIn <= LONGEST_INSTALL_RETRY_MS)) {
            if (record.countdownAt !== undefined) yield* setCountdown(undefined);
            return false;
          }
        }
        if (mandatory && state.status === "available" && now >= nextMandatoryDownloadAt) {
          nextMandatoryDownloadAt = now + MANDATORY_DOWNLOAD_LOOK_MS;
          meteredDownload = yield* networkCost.isMetered();
          yield* downloadAvailableUpdate("background").pipe(Effect.forkIn(serviceScope));
        }
        // Only a countdown that ran in front of the person counts.
        const countdownAt = countdownUnseen && !quitting ? undefined : record.countdownAt;

        const settings = yield* desktopSettings.get;
        const idle = quitting ? 0 : yield* powerMonitor.getSystemIdleTime;
        const decision = (runningWork: boolean) =>
          evaluateAutoInstall({
            now,
            availableAt: record.availableAt,
            version: record.version,
            requiredAt: record.requiredOfferedAt,
            installBy: record.installBy,
            preference: settings.installPreference,
            idleSince: Math.max(now - idle * 1000, awakeSince, blockedAt - AWAY_NOTICE),
            runningWork,
            quitting,
            postponeUntil: record.postponeUntil,
            countdownAt,
            managed: managedInstalls,
          });

        const downloaded =
          state.status === "downloaded" && state.downloadedVersion === record.version;
        if (quitting) {
          if (!downloaded || decision(true).action !== "install") return false;
          const result = yield* installWithExpectedVersion(record.version, quit);
          return result.accepted && !result.failed;
        }

        const whenIdle = decision(false);
        const away = whenIdle.action === "countdown" && whenIdle.away === true;
        const nextCountdownAt =
          !downloaded || whenIdle.action === "wait"
            ? undefined
            : whenIdle.action === "countdown" && !away
              ? whenIdle.installAt
              : countdownAt;
        if (countdownUnseen || nextCountdownAt === undefined) {
          workOutlastedCountdown = false;
          gapCountdown = false;
        }
        countdownUnseen = false;
        if (nextCountdownAt !== record.countdownAt) yield* setCountdown(nextCountdownAt);

        const canInstall = whenIdle.action === "install";
        const endsWork = whenIdle.action === "install" && whenIdle.endsWork === true;
        let installing = false;
        const install = Effect.gen(function* () {
          const attempts = (record.installAttempts ?? 0) + 1;
          autoInstallRecord = {
            ...(autoInstallRecord ?? record),
            installAttempts: attempts,
            retryInstallAt: now + installRetryDelayMs(attempts),
          };
          yield* persistAutoInstall(autoInstallRecord);
          const result = yield* installWithExpectedVersion(record.version);
          installing = result.accepted && !result.failed;
        });
        if (downloaded && endsWork) {
          const asked = yield* waitingSwitch.whileIdle(install, "force");
          // A server that does not answer cannot hold the update back either.
          if (asked.outcome !== "switched") yield* install;
          return installing;
        }
        const isRecording = downloaded && (yield* activeRecording);
        const attempt: IdleAttempt =
          !downloaded || whenIdle.action === "wait"
            ? { outcome: "switched" }
            : isRecording
              ? {
                  outcome: "busy",
                  blockers: [{ kind: "unknown", title: m(msg("Browser recording")) }],
                }
              : yield* waitingSwitch.whileIdle(
                  Effect.gen(function* () {
                    if (!canInstall || workOutlastedCountdown) return;
                    yield* install;
                  }),
                  nextCountdownAt === undefined
                    ? undefined
                    : canInstall || gapCountdown
                      ? "hold"
                      : "look",
                );
        const free = attempt.outcome === "switched";
        const isAway = idle * 1000 >= AWAY_NOTICE;
        if (!downloaded || !free || (isAway && whenIdle.action === "wait")) blockedAt = now;
        if (canInstall && nextCountdownAt !== undefined) {
          if (!free) workOutlastedCountdown = true;
          else if (workOutlastedCountdown) {
            workOutlastedCountdown = false;
            gapCountdown = true;
            yield* setCountdown(now + GAP_COUNTDOWN);
          }
        }
        const nextAwayInstallAt = away && downloaded && free ? whenIdle.installAt : undefined;
        const blockers = free || nextCountdownAt === undefined ? [] : attempt.blockers;
        if (nextAwayInstallAt !== awayInstallAt || !sameBlockers(blockers, scheduleBlockers)) {
          awayInstallAt = nextAwayInstallAt;
          scheduleBlockers = blockers;
          yield* emitState;
        }
        return installing;
      }),
    );

  const postpone = (choice: typeof DesktopUpdatePostpone.Type) =>
    scheduleMutex.withPermits(1)(
      Effect.gen(function* () {
        const record = autoInstallRecord;
        const state = yield* Ref.get(updateStateRef);
        if (
          record === undefined ||
          record.version !== state.availableVersion ||
          (state.enabled && record.requiredOfferedAt !== undefined) ||
          record.countdownAt !== undefined
        )
          return;
        const now = DateTime.toEpochMillis(yield* DateTime.now);
        // Fox installs nothing here, so this only hides the notice.
        const postponeUntil =
          manualInstall && (yield* isMandatoryNow)
            ? now + HOUR_MS
            : getAutoInstallPostponeUntil(choice, now, record.availableAt);
        if (postponeUntil <= now) return;
        autoInstallRecord = { ...record, postponeUntil };
        yield* persistAutoInstall(autoInstallRecord);
        yield* emitState;
      }),
    );

  // A check can fire before the network is back, as right after a wake. It gets one retry.
  const pollForUpdates = Effect.fn("desktop.updates.pollForUpdates")(function* (
    poller: DesktopUpdatePollerError["poller"],
  ) {
    if (!(yield* desktopSettings.get).automaticUpdates && !(yield* isMandatoryNow)) return;
    if (!(yield* checkForUpdates(poller))) return;
    if (yield* Ref.get(lastCheckFailedRef)) {
      yield* Effect.sleep(AUTO_UPDATE_RETRY_DELAY);
      if (!(yield* Ref.get(lastCheckFailedRef))) return;
      if (!(yield* checkForUpdates(`${poller}-retry`)) || (yield* Ref.get(lastCheckFailedRef)))
        return;
    }
    const state = yield* Ref.get(updateStateRef);
    if (state.status !== "available" || state.availableVersion === previousInstallTarget) return;
    // The offer stays on screen, so the user can still download it by hand.
    meteredDownload = yield* networkCost.isMetered();
    if (
      autoInstallRecord?.requiredOfferedAt === undefined &&
      !(yield* isMandatoryNow) &&
      meteredDownload
    ) {
      yield* logUpdaterInfo("skipping background download on a metered network", {
        version: state.availableVersion,
      });
      return;
    }
    yield* downloadAvailableUpdate("background");
  });

  const forkPoller = (
    poller: DesktopUpdatePollerError["poller"],
    schedule: (poll: Effect.Effect<void>) => Effect.Effect<unknown>,
  ) =>
    schedule(pollForUpdates(poller)).pipe(
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) {
          return Effect.void;
        }
        const error = new DesktopUpdatePollerError({ poller, cause });
        return logUpdaterError(error.message, {
          errorTag: error._tag,
          cause: describeUpdateErrorCause(error.cause),
          poller: error.poller,
        });
      }),
      Effect.forkScoped,
    );

  const startUpdatePollers: Effect.Effect<void, never, Scope.Scope> = Effect.gen(function* () {
    yield* runAutomaticInstall().pipe(
      Effect.repeat(Schedule.spaced("5 seconds")),
      Effect.forkScoped,
    );
    if (powerMonitor.isOnline !== undefined) {
      const isOnline = powerMonitor.isOnline;
      let wasOnline = yield* isOnline;
      yield* forkPoller("resume", (poll) =>
        Effect.gen(function* () {
          const online = yield* isOnline;
          const returned = online && !wasOnline;
          wasOnline = online;
          if (returned) yield* poll;
        }).pipe(Effect.repeat(Schedule.spaced("10 seconds"))),
      );
    }
    yield* forkPoller("startup", (poll) =>
      Effect.sleep(AUTO_UPDATE_STARTUP_DELAY).pipe(Effect.andThen(poll)),
    );
    yield* forkPoller("poll", (poll) =>
      Effect.sleep(AUTO_UPDATE_POLL_INTERVAL).pipe(Effect.andThen(poll), Effect.forever),
    );
    // A machine that slept through releases checks when it wakes, not at the next interval.
    const resumes = yield* Queue.sliding<void>(1);
    yield* powerMonitor.onSimpleEvent("resume", () => {
      wakeGeneration += 1;
      Queue.offerUnsafe(resumes, undefined);
    });
    yield* forkPoller("resume", (poll) =>
      Queue.take(resumes).pipe(
        Effect.andThen(
          Effect.gen(function* () {
            const generation = wakeGeneration;
            yield* Effect.sleep(AUTO_UPDATE_STARTUP_DELAY);
            yield* poll;
            checkedWakeGeneration = generation;
          }),
        ),
        Effect.forever,
      ),
    );
  }).pipe(Effect.withSpan("desktop.updates.startPollers"));

  const saveAutoInstall = (version: string) =>
    scheduleMutex.withPermits(1)(
      Effect.suspend(() =>
        autoInstallRecord?.version === version
          ? persistAutoInstall(autoInstallRecord)
          : Effect.void,
      ),
    );

  const handleUpdateAvailable = Effect.fn("desktop.updates.handleUpdateAvailable")(function* (
    raw: unknown,
  ) {
    yield* decodeUpdateInfo(raw).pipe(
      Effect.flatMap(
        Effect.fn("desktop.updates.applyUpdateAvailable")(function* (info) {
          const state = yield* Ref.get(updateStateRef);
          const metadata = readReleasePolicy(raw, releasePolicyPublicKey);
          const held =
            metadata === null ||
            metadata.withdrawn ||
            (metadata.rolloutPercentage < 100 && rolloutBucket >= metadata.rolloutPercentage);
          if (held || !(yield* offerable(info.version, state))) {
            scheduleBlockers = [];
            yield* logUpdaterInfo("ignoring update outside the selected channel or its floor", {
              version: info.version,
              channel: state.channel,
            });
            const checkedAt = yield* currentIsoTimestamp;
            const blocksDownload = held || info.version === rejectedVersion;
            const cleared = blocksDownload ? { ...state, downloadedVersion: null } : state;
            if (held && autoInstallRecord?.version === info.version) {
              const { minimumVersion: _minimum, reason: _reason, ...schedule } = autoInstallRecord;
              autoInstallRecord = { ...schedule, withdrawn: true };
              yield* setState(yield* noOfferState(cleared, checkedAt));
              yield* saveAutoInstall(info.version);
            } else {
              yield* setState(yield* noOfferState(cleared, checkedAt));
            }
            yield* Ref.set(lastLoggedDownloadMilestoneRef, -1);
            return;
          }
          const sameOffer = isOffered(state) && state.availableVersion === info.version;
          // A lagging mirror can offer a build newer than the app but older than its download.
          if (
            state.downloadedVersion !== null &&
            compareSemverVersions(info.version, state.downloadedVersion) < 0
          ) {
            yield* setState(yield* noOfferState(state, yield* currentIsoTimestamp));
            return;
          }

          const checkedAt = yield* currentIsoTimestamp;
          updateBytes = Math.max(0, ...(info.files?.map((file) => file.size ?? 0) ?? []));
          const now = Date.parse(checkedAt);
          // The day belongs to the first newer version that is not installed.
          const earlier =
            autoInstallRecord !== undefined &&
            autoInstallRecord.withdrawn !== true &&
            autoInstallRecord.version !== rejectedVersion &&
            compareSemverVersions(autoInstallRecord.version, environment.appVersion) > 0
              ? autoInstallRecord
              : undefined;
          const previous: AutoInstallRecord =
            autoInstallRecord?.version === info.version
              ? autoInstallRecord
              : {
                  version: info.version,
                  availableAt: earlier?.availableAt ?? now,
                  waited: earlier?.waited ?? 0,
                };
          const required =
            metadata.required ||
            (metadata.minimumVersion !== undefined &&
              compareSemverVersions(environment.appVersion, metadata.minimumVersion) < 0);
          const {
            requiredOfferedAt,
            minimumVersion: _minimum,
            reason: _reason,
            installBy: _installBy,
            withdrawn: _withdrawn,
            postponeUntil,
            countdownAt,
            ...schedule
          } = previous;
          const newlyRequired = required && requiredOfferedAt === undefined;
          const record = {
            ...schedule,
            ...(currentFeed === undefined ? {} : { feed: currentFeed }),
            ...(required ? { requiredOfferedAt: requiredOfferedAt ?? now } : {}),
            ...(newlyRequired || postponeUntil === undefined ? {} : { postponeUntil }),
            ...(newlyRequired || countdownAt === undefined ? {} : { countdownAt }),
            ...(metadata.installBy === undefined
              ? {}
              : { installBy: Date.parse(metadata.installBy) }),
            ...(metadata.minimumVersion === undefined
              ? {}
              : { minimumVersion: metadata.minimumVersion }),
            ...(metadata.reason === undefined ? {} : { reason: metadata.reason }),
          };
          const scheduleChanged =
            !autoInstallRecord || !sameAutoInstallRecord(autoInstallRecord, record);
          if (sameOffer && !scheduleChanged) return;
          if (scheduleChanged) autoInstallRecord = record;
          if (!sameOffer) scheduleBlockers = [];
          if (manualInstall) {
            yield* setState({
              ...reduceDesktopUpdateStateOnUpdateAvailable(state, info.version, checkedAt),
              status: "manual",
            });
            if (scheduleChanged) yield* saveAutoInstall(info.version);
            return;
          }
          const { releaseNotes, omittedReleaseCount } = normalizeDesktopUpdateReleaseNotes(
            // A mirror's notes come from the offered version's own manifest, not a GitHub feed entry.
            policy.feedUrl !== undefined ? info.releaseNotes : releaseNotesOfOfferedVersion(info),
            info.version,
            state.channel,
            info.releaseDate,
          );
          if (sameOffer) {
            yield* setState({ ...state, checkedAt });
          } else
            yield* setState(
              reduceDesktopUpdateStateOnUpdateAvailable(
                state,
                info.version,
                checkedAt,
                releaseNotes,
                omittedReleaseCount,
              ),
            );
          yield* Ref.set(lastLoggedDownloadMilestoneRef, -1);
          if (scheduleChanged) yield* saveAutoInstall(info.version);
          yield* logUpdaterInfo("update available", {
            version: info.version,
            releaseNoteGroups: releaseNotes.length,
            omittedReleaseCount,
          });
        }),
      ),
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) {
          return Effect.void;
        }
        const error = new DesktopUpdateEventHandlingError({ event: "update-available", cause });
        return logUpdaterWarning(error.message, {
          errorTag: error._tag,
          cause: describeUpdateErrorCause(error.cause),
          event: error.event,
        });
      }),
    );
  });

  const handleUpdateNotAvailable = Effect.gen(function* () {
    const checkedAt = yield* currentIsoTimestamp;
    const state = yield* Ref.get(updateStateRef);
    // Only the feed that made the offer can withdraw it.
    if (
      autoInstallRecord !== undefined &&
      (autoInstallRecord.feed ?? currentFeed) === currentFeed
    ) {
      autoInstallRecord = { ...autoInstallRecord, withdrawn: true };
      yield* saveAutoInstall(autoInstallRecord.version);
    }
    yield* setState(yield* noOfferState(state, checkedAt));
    yield* Ref.set(lastLoggedDownloadMilestoneRef, -1);
    yield* logUpdaterInfo("no updates available");
  }).pipe(Effect.withSpan("desktop.updates.handleUpdateNotAvailable"));

  const handleUpdaterError = Effect.fn("desktop.updates.handleUpdaterError")(function* (
    cause: unknown,
  ) {
    const activeAction = yield* activeUpdateAction;
    const error = new DesktopUpdaterReportedError({
      operation: Option.match(activeAction, {
        onNone: () => "background" as const,
        onSome: (action) => (action === "install-recovery" ? "install" : action),
      }),
      cause,
    });
    if (Option.isSome(activeAction) && activeAction.value === "install") {
      const reason = describeUpdateErrorCause(error.cause);
      yield* recoverFailedInstall(`${error.message} ${reason}`);
      yield* logUpdaterError(error.message, {
        errorTag: error._tag,
        cause: reason,
        operation: error.operation,
      });
      return;
    }

    if (Option.isNone(activeAction)) {
      const checkedAt = yield* currentIsoTimestamp;
      yield* updateState(({ trackMismatch: _trackMismatch, ...current }) => ({
        ...current,
        status: "error",
        message: error.message,
        checkedAt,
        downloadPercent: null,
        errorContext: current.errorContext,
        canRetry: getCanRetryFromState(current),
      }));
    }

    yield* logUpdaterError(error.message, {
      errorTag: error._tag,
      cause: describeUpdateErrorCause(error.cause),
      operation: error.operation,
    });
  });

  const handleDownloadProgress = Effect.fn("desktop.updates.handleDownloadProgress")(function* (
    raw: unknown,
  ) {
    yield* decodeDownloadProgressInfo(raw).pipe(
      Effect.flatMap(
        Effect.fn("desktop.updates.applyDownloadProgress")(function* (progress) {
          const percent = Math.floor(progress.percent);
          const outcome = yield* stateMutex.withPermits(1)(
            Effect.gen(function* () {
              const state = yield* Ref.get(updateStateRef);
              if (state.status === "downloaded") {
                return "ignored" as const;
              }
              if (
                !shouldBroadcastDownloadProgress(state, progress.percent) &&
                state.message === null
              ) {
                return "unchanged" as const;
              }
              const nextState = reduceDesktopUpdateStateOnDownloadProgress(state, progress.percent);
              yield* setStateLocked(nextState);
              return "updated" as const;
            }),
          );
          if (outcome === "ignored") {
            return;
          }
          if (outcome === "updated") {
            yield* emitState;
          }
          const milestone = percent - (percent % 10);
          const lastLoggedMilestone = yield* Ref.get(lastLoggedDownloadMilestoneRef);
          if (milestone > lastLoggedMilestone) {
            yield* Ref.set(lastLoggedDownloadMilestoneRef, milestone);
            yield* logUpdaterInfo("download progress", { percent });
          }
        }),
      ),
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) {
          return Effect.void;
        }
        const error = new DesktopUpdateEventHandlingError({ event: "download-progress", cause });
        return logUpdaterWarning(error.message, {
          errorTag: error._tag,
          cause: describeUpdateErrorCause(error.cause),
          event: error.event,
        });
      }),
    );
  });

  const handleUpdateDownloaded = Effect.fn("desktop.updates.handleUpdateDownloaded")(function* (
    raw: unknown,
  ) {
    yield* decodeUpdateInfo(raw).pipe(
      Effect.flatMap(
        Effect.fn("desktop.updates.applyUpdateDownloaded")(function* (info) {
          const state = yield* Ref.get(updateStateRef);
          // A download can finish after its track switch moved on; never offer that build.
          const metadata = readReleasePolicy(raw, releasePolicyPublicKey);
          if (
            metadata === null ||
            metadata.withdrawn ||
            (metadata.rolloutPercentage < 100 && rolloutBucket >= metadata.rolloutPercentage) ||
            !(yield* offerable(info.version, state))
          ) {
            yield* logUpdaterInfo("ignoring download outside the selected channel or its floor", {
              version: info.version,
              channel: state.channel,
            });
            // Its progress events left the updater "downloading", which would block every check.
            if (state.status === "downloading") {
              yield* setState(
                reduceDesktopUpdateStateOnNoUpdate(state, yield* currentIsoTimestamp),
              );
            }
            return;
          }
          yield* Ref.set(
            downloadedFileRef,
            Option.map(Option.fromNullishOr(info.downloadedFile), (path) => ({
              path,
              hashes: info.files?.map(({ sha512 }) => sha512) ?? [],
            })),
          );
          yield* setState(reduceDesktopUpdateStateOnDownloadComplete(state, info.version));
          yield* logUpdaterInfo("update downloaded", { version: info.version });
        }),
      ),
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) {
          return Effect.void;
        }
        const error = new DesktopUpdateEventHandlingError({ event: "update-downloaded", cause });
        return Effect.gen(function* () {
          const recovered = yield* stateMutex.withPermits(1)(
            Effect.gen(function* () {
              const state = yield* Ref.get(updateStateRef);
              if (state.status !== "downloading") return false;
              yield* setStateLocked(
                reduceDesktopUpdateStateOnDownloadFailure(state, error.message),
              );
              return true;
            }),
          );
          if (recovered) yield* emitState;
          yield* logUpdaterWarning(error.message, {
            errorTag: error._tag,
            cause: describeUpdateErrorCause(error.cause),
            event: error.event,
          });
        });
      }),
    );
  });

  yield* SubscriptionRef.changes(waitingSwitch.state).pipe(
    Stream.drop(1),
    Stream.runForEach(() => emitState),
    Effect.forkScoped,
  );

  let notedStartup = false;
  const noteStartup = Effect.gen(function* () {
    if (notedStartup) return;
    notedStartup = true;
    rejectedVersion = yield* fileSystem
      .readFileString(rejectedVersionPath)
      .pipe(Effect.orElseSucceed(() => undefined));
    const installRecord = yield* fileSystem.readFileString(installRecordPath).pipe(
      Effect.flatMap(decodeInstallRecord),
      Effect.orElseSucceed(() => undefined),
    );
    if (
      installRecord?.targetVersion === environment.appVersion &&
      installRecord.fromVersion !== environment.appVersion
    ) {
      const startupAttempts = (installRecord.startupAttempts ?? 0) + 1;
      yield* encodeInstallRecord({ ...installRecord, startupAttempts }).pipe(
        Effect.flatMap((body) => fileSystem.writeFileString(installRecordPath, body)),
        Effect.ignore({ log: true }),
      );
    } else if (installRecord && (installRecord.startupAttempts ?? 0) >= 2) {
      rejectedVersion = installRecord.targetVersion;
      yield* fileSystem.writeFileString(rejectedVersionPath, rejectedVersion).pipe(Effect.ignore);
    }
  });

  return DesktopUpdates.of({
    getState,
    isActionActive: activeUpdateAction.pipe(Effect.map(Option.isSome)),
    isInstallActive: activeUpdateAction.pipe(
      Effect.map((action) => Option.isSome(action) && action.value === "install"),
    ),
    subscribe: stateMutex.withPermits(1)(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(stateChanges);
        const latest = yield* Ref.get(updateStateRef);
        return { latest, changes: Stream.fromSubscription(subscription) };
      }),
    ),
    emitState,
    disabledReason: Ref.get(updateStateRef).pipe(
      Effect.flatMap((state) => resolveStateDisabledReason(state.channel)),
    ),
    configure: Effect.gen(function* () {
      const context = yield* Effect.context<never>();
      // Runs synchronously up to the first await, so a check's outcome is applied before the
      // check's promise resolves and wakes the actions waiting on it.
      const runEffect = (effect: Effect.Effect<void>) => {
        void Effect.runPromiseWith(context)(effect);
      };

      autoInstallRecord = yield* fileSystem.readFileString(autoInstallPath).pipe(
        Effect.flatMap(decodeAutoInstallRecord),
        Effect.orElseSucceed(() => undefined),
      );
      rolloutBucket = yield* getRolloutBucket;
      yield* noteStartup;

      const notAppliedInstall = yield* readNotAppliedInstall;
      // During the install grace period the old app may still be running.
      previousInstallTarget = Option.getOrUndefined(notAppliedInstall.version);
      if (Option.isSome(notAppliedInstall.version)) {
        if (notAppliedInstall.pendingMs === 0) {
          yield* flagNotAppliedInstall(notAppliedInstall.version.value);
        } else {
          // Decide once the installer has had time to finish; it usually ends this process first.
          yield* Effect.sleep(Duration.millis(notAppliedInstall.pendingMs)).pipe(
            Effect.andThen(readNotAppliedInstall),
            Effect.flatMap(({ version, pendingMs }) =>
              Option.isNone(version) || pendingMs > 0
                ? Effect.void
                : flagNotAppliedInstall(version.value).pipe(
                    Effect.andThen(
                      updateState((state) => ({ ...state, notAppliedVersion: version.value })),
                    ),
                  ),
            ),
            Effect.forkScoped,
          );
        }
      }

      if (policy.feedUrl !== undefined) {
        // The administrator's mirror replaces the GitHub feed baked into app-update.yml.
        yield* electronUpdater.setFeedURL({
          provider: "generic",
          url: policy.feedUrl,
        } as ElectronUpdater.ElectronUpdaterFeedUrl);
      } else if (officialFeed) {
        const [owner, repo] = FOX_RELEASES_REPOSITORY.split("/");
        yield* electronUpdater.setFeedURL({
          provider: "custom",
          updateProvider: FoxReleaseProvider,
          owner,
          repo,
        } as ElectronUpdater.ElectronUpdaterFeedUrl);
      }

      // Whoever ran a beta stays on betas when a stable version comes out.
      if (
        isBetaVersion(environment.appVersion) &&
        (yield* desktopSettings.get).betaUpdates === null
      ) {
        yield* desktopSettings
          .setUpdatePreferences({ beta: true })
          .pipe(Effect.catch((error) => logUpdaterWarning(error.message)));
      }
      const savedSettings = yield* desktopSettings.get;
      const settings = savedSettings.automaticUpdates
        ? savedSettings
        : yield* desktopSettings.setUpdatePreferences({ automatic: true }).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                automaticUpdatesChanged = true;
              }),
            ),
            Effect.map(({ settings }) => settings),
            Effect.orElseSucceed(() => savedSettings),
          );
      const disabledReason = yield* resolveDisabledReason;
      // A blocked nightly channel still lets the user switch back to stable, so it stays updatable.
      yield* Ref.set(
        desktopState.canInstallUpdates,
        !manualInstall && Option.isNone(disabledReason),
      );
      yield* setState(
        yield* baseUpdateState(
          settings.updateChannel,
          Option.orElse(disabledReason, () => channelBlockedReason(settings.updateChannel)),
        ),
      );
      if (Option.isSome(disabledReason)) {
        // The menu loads the saved language after the updater publishes its initial state.
        const refreshMessage = Effect.gen(function* () {
          const message = Option.getOrNull(yield* resolveDisabledReason);
          const state = yield* Ref.get(updateStateRef);
          if (state.status === "disabled" && state.message !== message) {
            yield* setState({ ...state, message });
          }
        });
        const unsubscribe = onLocaleChange(() => runEffect(refreshMessage));
        yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));
        return;
      }
      yield* Ref.set(updaterConfiguredRef, true);

      yield* electronUpdater.setAutoDownload(false);
      yield* electronUpdater.setAutoInstallOnAppQuit(false);
      yield* applyAutoUpdaterChannel(settings.updateChannel);
      yield* electronUpdater.setDisableDifferentialDownload(
        isArm64HostRunningIntelBuild(environment.runtimeInfo),
      );

      if (isArm64HostRunningIntelBuild(environment.runtimeInfo)) {
        yield* logUpdaterInfo(
          "Apple Silicon host detected while running Intel build; updates will switch to arm64 packages",
        );
      }

      yield* electronUpdater.on("checking-for-update", () => {
        runEffect(
          logUpdaterInfo("looking for updates").pipe(
            Effect.withSpan("desktop.updates.handleCheckingForUpdate"),
          ),
        );
      });
      yield* electronUpdater.on("update-available", (info: unknown) => {
        runEffect(handleUpdateAvailable(info));
      });
      yield* electronUpdater.on("update-not-available", () => {
        runEffect(handleUpdateNotAvailable);
      });
      yield* electronUpdater.on("error", (error: unknown) => {
        // A forwarded native error must not restart a backend that is still stopping.
        if (preparingInstall) preparingInstall.error = Option.some(error);
        else runEffect(handleUpdaterError(error));
      });
      if (manualInstall) return yield* startUpdatePollers;
      yield* electronUpdater.on("download-progress", (progress: unknown) => {
        runEffect(handleDownloadProgress(progress));
      });
      yield* electronUpdater.on("update-downloaded", (info: unknown) => {
        runEffect(handleUpdateDownloaded(info));
      });

      yield* startUpdatePollers;
    }).pipe(Effect.withSpan("desktop.updates.configure")),
    setChannel: Effect.fn("desktop.updates.setChannel")(function* (
      nextChannel: DesktopUpdateChannel,
      options?: { readonly minimumVersion?: string | undefined },
    ) {
      yield* Effect.annotateCurrentSpan({ channel: nextChannel });
      if (Option.isSome(channelBlockedReason(nextChannel))) {
        return yield* new DesktopUpdateChannelManagedError({
          channel: nextChannel,
          policyMessage: policy.message ?? "Your administrator manages Fox updates.",
        });
      }
      // A background check holds the updater only briefly, so wait it out instead of refusing.
      const activeAction = yield* tryStartChannelChange.pipe(
        Effect.repeat({
          while: (active) => Option.isSome(active) && active.value === "check",
          schedule: Schedule.spaced(CHANNEL_CHANGE_RETRY_DELAY),
          times: CHANNEL_CHANGE_RETRIES,
        }),
      );
      if (Option.isSome(activeAction)) {
        return yield* new DesktopUpdateActionInProgressError({
          action: activeAction.value === "install-recovery" ? "install" : activeAction.value,
          requestedChannel: nextChannel,
        });
      }

      return yield* Effect.gen(function* () {
        const previousFloor = yield* Ref.getAndSet(
          releaseFloorRef,
          Option.fromNullishOr(options?.minimumVersion),
        );
        const state = yield* Ref.get(updateStateRef);
        const retained = state.downloadedVersion ?? state.availableVersion;
        // A build from another track re-checks, so retrying a track switch finds an older release.
        // So does a retained offer below the new floor, which must not install.
        if (
          nextChannel === state.channel &&
          nextChannel === desktopUpdateChannelOf(environment.appVersion) &&
          (retained === null || (yield* offerable(retained, state)))
        ) {
          return state;
        }

        yield* desktopSettings.setUpdateChannel(nextChannel).pipe(
          Effect.onError(() => Ref.set(releaseFloorRef, previousFloor)),
          Effect.mapError(
            (cause) => new DesktopUpdateChannelPersistenceError({ channel: nextChannel, cause }),
          ),
        );

        const disabledReason = yield* resolveDisabledReason;
        yield* setState(yield* baseUpdateState(nextChannel, disabledReason));

        if (Option.isSome(disabledReason) || !(yield* Ref.get(updaterConfiguredRef))) {
          return yield* Ref.get(updateStateRef);
        }

        yield* applyAutoUpdaterChannel(nextChannel);
        // Only leaving the running build's track can need an older release.
        yield* checkForUpdates(
          "channel-change",
          "held",
          nextChannel !== desktopUpdateChannelOf(environment.appVersion),
        );
        return yield* Ref.get(updateStateRef);
      }).pipe(Effect.ensuring(finishUpdateAction("channel")));
    }),
    setPreferences: Effect.fn("desktop.updates.setPreferences")(function* (preferences) {
      const before = yield* desktopSettings.get;
      const { settings } = yield* desktopSettings.setUpdatePreferences({
        ...preferences,
        automatic: true,
      });
      if (preferences.postpone !== undefined) yield* postpone(preferences.postpone);
      const state = yield* updateState((current) => ({
        ...current,
        automatic: settings.automaticUpdates,
        installPreference: settings.installPreference ?? "away",
        beta: settings.betaUpdates === true,
      }));
      if (!(yield* Ref.get(updaterConfiguredRef))) return yield* getState;
      if (settings.betaUpdates !== before.betaUpdates) {
        yield* applyAutoUpdaterChannel(state.channel);
        const offered = state.downloadedVersion ?? state.availableVersion;
        if (offered !== null && !(yield* offerable(offered, state))) {
          yield* setState(yield* baseUpdateState(state.channel, Option.none()));
        }
      }
      return yield* getState;
    }),
    check: Effect.fn("desktop.updates.check")(function* (
      reason: string,
      options?: { readonly allowDowngrade?: boolean },
    ) {
      yield* Effect.annotateCurrentSpan({ reason });
      if (!(yield* Ref.get(updaterConfiguredRef))) {
        return {
          checked: false,
          state: yield* Ref.get(updateStateRef),
        };
      }
      const checked = yield* checkForUpdates(reason, "acquire", options?.allowDowngrade === true);
      if (checked && reason === "web-ui") {
        const checkedAt = yield* currentIsoTimestamp;
        yield* updateState((state) => ({ ...state, checkedAt }));
      }
      return {
        checked,
        state: yield* Ref.get(updateStateRef),
      };
    }),
    download: Effect.gen(function* () {
      const result = yield* downloadAvailableUpdate("explicit");
      return {
        accepted: result.accepted,
        completed: result.completed,
        state: yield* Ref.get(updateStateRef),
      };
    }).pipe(Effect.withSpan("desktop.updates.download")),
    noteStartup,
    markStartupHealthy: Effect.gen(function* () {
      const record = yield* fileSystem.readFileString(installRecordPath).pipe(
        Effect.flatMap(decodeInstallRecord),
        Effect.orElseSucceed(() => undefined),
      );
      const confirmed =
        record?.targetVersion === environment.appVersion &&
        record.fromVersion !== record.targetVersion
          ? record
          : undefined;
      yield* pruneDesktopUpdateBackups(environment.stateDir, undefined, confirmed).pipe(
        Effect.ignore({ log: true }),
      );
      if (confirmed !== undefined) {
        updatedVersion = environment.appVersion;
        yield* removeInstallRecord;
        yield* emitState;
      }
    }),
    setRecordingCheck: Effect.fn("DesktopUpdates.setRecordingCheck")((check) =>
      Effect.sync(() => {
        activeRecording = check;
      }),
    ),
    installOnQuit: Effect.fn("DesktopUpdates.installOnQuit")(function (steps) {
      return runAutomaticInstall(steps);
    }),
    install: installWhenIdle().pipe(
      Effect.map(({ accepted, completed, state }) => ({ accepted, completed, state })),
    ),
    installPrepared: Effect.fn("DesktopUpdates.installPrepared")(
      function (expectedVersion, options) {
        return options?.now === true
          ? installWithExpectedVersion(expectedVersion)
          : installWhenIdle(expectedVersion);
      },
    ),
  });
});

export const layer = Layer.effect(DesktopUpdates, make);
