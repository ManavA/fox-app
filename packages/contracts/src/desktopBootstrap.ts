import * as Schema from "effect/Schema";

import { NodeId, PortSchema, PositiveInt, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

// A supervisor must not restart a server refused by the state-directory owner.
export const SERVER_EXIT_CODE_STATE_DIR_OWNED = 78;
// A server the managed policy refused, so the desktop app blames the policy rather than the release.
export const SERVER_EXIT_CODE_MANAGED_POLICY = 77;
// The bundled server rejected the database's migration history. Retrying the same build cannot help.
export const SERVER_EXIT_CODE_INCOMPATIBLE_DATABASE = 76;
// A data folder is on a drive that is not attached. The output names it.
export const SERVER_EXIT_CODE_MISSING_FOLDER = 75;

export const DesktopBackendBootstrap = Schema.Struct({
  mode: Schema.Literal("desktop"),
  noBrowser: Schema.Boolean,
  port: PortSchema,
  // Omit in WSL to use the Linux home instead of the mapped Windows directory.
  t3Home: Schema.optional(Schema.String),
  host: Schema.String,
  desktopBootstrapToken: Schema.String,
  // Derives rotating tokens instead of trusting desktopBootstrapToken indefinitely; see @t3tools/shared/desktopBootstrapToken.
  desktopBootstrapSecret: Schema.optionalKey(Schema.String),
  // Fresh per launch. A backend without a control channel proves it holds this before it counts as ready; see @t3tools/shared/desktopReadinessProof.
  desktopReadinessSecret: Schema.optionalKey(Schema.String),
  // Native owns an explicit Stop everything action and keeps the same backend across GUI quits.
  desktopKeepWorking: Schema.optionalKey(Schema.Boolean),
  // Absent means the backend must hydrate PATH, as WSL and older desktops require.
  shellEnvironmentPrepared: Schema.optionalKey(Schema.Boolean),
  tailscaleServeEnabled: Schema.Boolean,
  tailscaleServePort: PortSchema,
  // The person turned Tailscale off: take back a route that the last server left on that port.
  tailscaleServeClose: Schema.optionalKey(Schema.Boolean),
  otlpTracesUrl: Schema.optional(Schema.String),
  otlpMetricsUrl: Schema.optional(Schema.String),
  otlpLogsUrl: Schema.optional(Schema.String),
  desktopTelemetryFd: Schema.optionalKey(PositiveInt),
  desktopTelemetryControlFd: Schema.optionalKey(PositiveInt),
  // Whether the spawning desktop app can install updates when the server requests one.
  desktopAppUpdate: Schema.optionalKey(Schema.Boolean),
  desktopBrowserFd: Schema.optionalKey(PositiveInt),
  desktopBrowserControlFd: Schema.optionalKey(PositiveInt),
  desktopComputerFd: Schema.optionalKey(PositiveInt),
  desktopComputerControlFd: Schema.optionalKey(PositiveInt),
  computerControlPath: Schema.optionalKey(TrimmedNonEmptyString),
  resourceMonitorPath: Schema.optionalKey(TrimmedNonEmptyString),
});

export type DesktopBackendBootstrap = typeof DesktopBackendBootstrap.Type;

/** Written to `<t3Home>/runtime` before update shutdown so the backend retains its managed tunnel. */
export const DESKTOP_UPDATE_RESTART_MARKER_FILE = "desktop-update-restart";

export const DESKTOP_UPDATE_IN_PROGRESS_MARKER_FILE = "desktop-update-in-progress";
export const DESKTOP_UPDATE_IN_PROGRESS_TTL_MS = 60_000;

/** In the server's state folder: what the terminal host needs, and the note below. */
export const TERMINAL_HOST_DIRECTORY = "terminal-host";
/** The desktop app leaves it there before it stops its server for good: the terminals end too. */
export const END_TERMINALS_FILE = "end-terminals";
/** A local native launcher can ask its verified background engine to stop by runtime owner ID. */
export const NATIVE_ENGINE_STOP_FILE = "native-engine-stop";
/** Followed by the process id: the person chose that the server goes on after Fox quits. */
export const NATIVE_ENGINE_KEEP_FILE = "native-engine-keep";

/** In the server's `secrets` directory. The desktop app signs in to the background service with it. */
export const DESKTOP_SERVICE_SECRET_FILE = "desktop-service";

/** What `fox-app service app` prints for the desktop app. */
export const DesktopServiceOutcome = Schema.Struct({
  outcome: Schema.Literals(["current", "outdated", "installed", "newer"]),
});
export type DesktopServiceOutcome = typeof DesktopServiceOutcome.Type;

/** Tells the desktop app whether replacing the service now would end someone's work. */
export const DESKTOP_SERVICE_ACTIVITY_PATH = "/api/desktop/activity";
/** `fox-app` asks a working service here to restart itself later. */
export const SERVICE_RESTART_PATH = "/api/service/restart";
export const ServiceRestartInput = Schema.Struct({ targetVersion: TrimmedNonEmptyString });
export const DESKTOP_HANDOFF_HEADER = "x-t3-desktop-handoff";
/**
 * For an update that has waited its day. Only turns and what agents wait for count as work then.
 * "hold" also keeps new turns in their queues until the update is in or nobody asks any more.
 */
export const DESKTOP_HANDOFF_GAP_PARAM = "gap";
export const DesktopHandoffGap = Schema.Literals(["look", "hold"]);
export type DesktopHandoffGap = typeof DesktopHandoffGap.Type;

/** Something a restart of the server would stop. "unknown" is work the server could not rule out. */
export const RunningWork = Schema.Struct({
  kind: Schema.Literals(["chat", "terminal", "agent", "unknown"]),
  title: Schema.String,
  /** When a turn or an agent's work began. */
  since: Schema.optionalKey(Schema.String),
  /** One of the update holders in the shared package, whose title a client can translate. */
  holder: Schema.optionalKey(Schema.String),
  subject: Schema.optionalKey(Schema.String),
});
export type RunningWork = typeof RunningWork.Type;

export const OPEN_RUNNING_WORK_MENU_ACTION = "open-running-work";

export const RunningWorkEntry = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("chat"),
    title: Schema.String,
    threadId: ThreadId,
    since: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literals(["terminal", "agent"]),
    title: Schema.String,
    threadId: ThreadId,
    terminalId: Schema.String,
    lastActivity: Schema.String,
    commandStartedAt: Schema.optionalKey(Schema.Finite),
  }),
  Schema.Struct({
    kind: Schema.Literal("subagent"),
    title: Schema.String,
    threadId: ThreadId,
    subagentId: NodeId,
    since: Schema.String,
    canStop: Schema.Boolean,
  }),
  Schema.Struct({ kind: Schema.Literal("unknown"), title: Schema.Literal("") }),
]);
export type RunningWorkEntry = typeof RunningWorkEntry.Type;

export const DesktopServiceActivity = Schema.Struct({
  working: Schema.Boolean,
  commandRunning: Schema.optionalKey(Schema.Boolean),
  /** Absent from older servers. */
  blockers: Schema.optionalKey(Schema.Array(RunningWork)),
});
