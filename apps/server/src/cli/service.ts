import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as GlobalFlag from "effect/cli/GlobalFlag";
import * as Prompt from "effect/cli/Prompt";

import packageJson from "../../package.json" with { type: "json" };
import * as BootService from "../cloud/bootService.ts";
import type { PinnedRuntimeProgress } from "../cloud/pinnedRuntime.ts";
import * as ServiceProtection from "../cloud/serviceProtection.ts";
import { compareExactServiceVersions, SERVICE_SWITCH_NOW_ENV } from "../cloud/serviceProtocol.ts";
import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import { endHostedTerminals } from "../terminal/TerminalHostAdapter.ts";
import { appServiceCommand } from "./appService.ts";
import { projectLocationFlags, resolveCliAuthConfig } from "./config.ts";
import { resolveEntryPath, resolveHostCliHint } from "./invocation.ts";
import { readServiceEnv, writeServiceEnv } from "./serviceEnv.ts";
import {
  describeWaitingSwitch,
  makeServiceSwitch,
  ServiceSwitchRef,
  type SwitchReadiness,
} from "./serviceSwitch.ts";
import { createUpdateProgress } from "./updateProgress.ts";

export const layer = (config: ServerConfig.ServerConfig["Service"]) =>
  Layer.unwrap(
    Effect.map(Effect.serviceOption(BootService.BootService), (existing) =>
      Option.match(existing, {
        onSome: (service) => Layer.succeed(BootService.BootService, service),
        onNone: () =>
          BootService.layer({
            baseDir: config.baseDir,
            logsDir: config.logsDir,
            cliVersion: packageJson.version,
          }).pipe(Layer.provide(ProcessRunner.layer)),
      }),
    ),
  );

export type ServiceReconcileResult =
  | {
      readonly changed: false;
      readonly status: BootService.BootServiceStatus;
    }
  | {
      readonly changed: true;
      readonly previouslyInstalled: boolean;
      readonly plan: BootService.BootServicePlan;
      /** Set when the running service keeps its version until its work ends. */
      readonly waiting?: {
        readonly readiness: Exclude<SwitchReadiness, { readonly _tag: "Ready" }>;
        readonly scheduled: boolean;
      };
    };

/** The service's readiness to restart, or undefined when running work may stop. */
const prepareSwitch = Effect.fn("cli.service.prepare_switch")(function* (now: boolean) {
  const environment = yield* HostProcess.Environment;
  if (now || environment[SERVICE_SWITCH_NOW_ENV] === "1") return undefined;
  const config = yield* ServerConfig.ServerConfig;
  const serviceSwitch = (yield* ServiceSwitchRef) ?? makeServiceSwitch(config);
  return { serviceSwitch, readiness: yield* serviceSwitch.prepare };
});

/** Restarts the service, or leaves that to the service itself while something runs in it. */
export const restartService = Effect.fn("cli.service.restart")(function* (now: boolean) {
  const service = yield* BootService.BootService;
  const status = yield* service.status;
  // A service of another home is never restarted from here, so its work does not matter.
  const prepared =
    status.installed && status.otherBaseDir === undefined ? yield* prepareSwitch(now) : undefined;
  if (prepared !== undefined && prepared.readiness._tag !== "Ready") {
    const { readiness, serviceSwitch } = prepared;
    const targetVersion = status.installedVersion ?? packageJson.version;
    const scheduled = yield* serviceSwitch.restartWhenIdle(targetVersion);
    return { _tag: "Waiting" as const, readiness, scheduled };
  }
  const outcome = yield* service.restart.pipe(
    Effect.onError(() =>
      prepared?.readiness._tag === "Ready" ? prepared.readiness.release : Effect.void,
    ),
  );
  return { _tag: "Restarted" as const, outcome };
});

export const reconcileService = Effect.fn("cli.service.reconcile")(function* (options?: {
  readonly allowDowngrade?: boolean;
  readonly start?: boolean;
  /** Stops running agents and terminals instead of waiting for them. */
  readonly now?: boolean;
  readonly onProgress?: (progress: PinnedRuntimeProgress) => void;
}) {
  const { baseDir } = yield* ServerConfig.ServerConfig;
  const service = yield* BootService.BootService;
  const status = yield* service.status;
  // Before the downgrade check, which reads this home's state, not the service's.
  if (status.otherBaseDir !== undefined) {
    return yield* new BootService.BootServiceOtherBaseDirError({
      installedBaseDir: status.otherBaseDir,
      baseDir,
    });
  }
  if (status.installed && status.current) {
    return { changed: false, status } satisfies ServiceReconcileResult;
  }
  if (status.supported && !status.installed) {
    // A new service listens on this machine only, until `fox-app up` opens the local network.
    const { entries } = yield* readServiceEnv(baseDir);
    if (entries.T3CODE_LAN === undefined && entries.T3CODE_HOST === undefined) {
      yield* writeServiceEnv(baseDir, { T3CODE_LAN: "false" });
    }
  }
  if (
    status.installedVersion !== undefined &&
    options?.allowDowngrade !== true &&
    compareExactServiceVersions(packageJson.version, status.installedVersion) < 0
  ) {
    return yield* new BootService.BootServiceDowngradeRefusedError({
      installedVersion: status.installedVersion,
      targetVersion: packageJson.version,
    });
  }
  const prepared =
    status.installed && options?.start !== false
      ? yield* prepareSwitch(options?.now === true)
      : undefined;
  if (prepared !== undefined && prepared.readiness._tag !== "Ready") {
    const { readiness, serviceSwitch } = prepared;
    const plan = yield* service.install({ ...options, start: false });
    return {
      changed: true,
      previouslyInstalled: true,
      plan,
      waiting: { readiness, scheduled: yield* serviceSwitch.restartWhenIdle(packageJson.version) },
    } satisfies ServiceReconcileResult;
  }
  const plan = yield* service
    .install(options)
    .pipe(
      Effect.onError(() =>
        prepared?.readiness._tag === "Ready" ? prepared.readiness.release : Effect.void,
      ),
    );
  return {
    changed: true,
    previouslyInstalled: status.installed,
    plan,
  } satisfies ServiceReconcileResult;
});

export function formatServiceChange(
  result: Extract<ServiceReconcileResult, { readonly changed: true }>,
  nowCommand: string,
): string {
  if (result.waiting !== undefined) {
    return describeWaitingSwitch({
      ...result.waiting,
      targetVersion: packageJson.version,
      nowCommand,
    });
  }
  if (result.plan.handedOff === true) {
    return `Service update to t3@${packageJson.version} queued. This session will disconnect.\nLog: ${result.plan.logPath}`;
  }
  return `Service ${result.previouslyInstalled ? "updated" : "installed"} · t3@${packageJson.version}\nLog: ${result.plan.logPath}`;
}

const MEMORY_CONTROLLER_DISABLED =
  "the kernel's memory cgroup controller is disabled. Add `cgroup_enable=memory` to the kernel command line and reboot.";

function formatProtection(
  protection: ServiceProtection.ServiceProtectionState | undefined,
): ReadonlyArray<string> {
  if (protection === undefined) return [];
  return [
    !protection.memoryControllerAvailable
      ? `  Memory protection: unavailable, ${MEMORY_CONTROLLER_DISABLED}`
      : protection.unprotected === undefined
        ? `  Memory protection: on${protection.setByProtect ? " (fox-app service protect)" : ""}`
        : `  Memory protection: off, ${protection.unprotected} grants none. Run \`fox-app service protect\`.`,
    ...(protection.oomScoreAdj === undefined ? [] : [`  OOM score: ${protection.oomScoreAdj}`]),
  ];
}

function formatServiceStatus(
  status: BootService.BootServiceStatus,
  cliVersion: string,
  commands: { readonly install: string; readonly restart: string; readonly update: string },
  protection?: ServiceProtection.ServiceProtectionState,
): string {
  if (!status.supported) {
    return "Fox service\n  Status: unavailable on this machine\n  Supported on: Linux with systemd, macOS with launchd, Windows with Task Scheduler";
  }
  if (!status.installed) {
    return `Fox service\n  Status: not installed\n  Next: Run \`${commands.install}\`.`;
  }
  if (status.otherBaseDir !== undefined) {
    return [
      "Fox service",
      "  Status: installed for another T3 home",
      `  Base dir: ${status.otherBaseDir}`,
      `  Next: Pass \`${BootService.formatBootServiceBaseDirOption(status.otherBaseDir)}\` to manage it.`,
    ].join("\n");
  }
  const installedVersion = status.installedVersion ?? cliVersion;
  const problems = (status.problems ?? []).map(
    (problem) => `  [${problem}] ${BootService.formatBootServiceProblem(problem, commands)}`,
  );
  if (
    !status.current &&
    status.installedVersion !== undefined &&
    compareExactServiceVersions(status.installedVersion, cliVersion) > 0
  ) {
    return [
      "Fox service",
      `  Status: installed · t3@${installedVersion} (newer than this t3@${cliVersion} CLI)`,
      `  Unit: ${status.unitPath}`,
      `  Logs: ${status.logPath}`,
      ...formatProtection(protection),
      ...problems,
      `  Next: Run \`${commands.update}\` to match it, or pass \`--allow-downgrade\` to \`${commands.install}\` explicitly.`,
    ].join("\n");
  }
  return [
    "Fox service",
    `  Status: ${status.current ? `installed · t3@${installedVersion}` : "needs an update or repair"}`,
    `  Unit: ${status.unitPath}`,
    `  Logs: ${status.logPath}`,
    ...formatProtection(protection),
    ...problems,
    ...(status.current ? [] : [`  Next: Run \`${commands.install}\` to repair it.`]),
  ].join("\n");
}

const runServiceCommand = Effect.fn("cli.service.run")(function* <A, E, R>(
  flags: { readonly baseDir: Parameters<typeof resolveCliAuthConfig>[0]["baseDir"] },
  run: Effect.Effect<A, E, R>,
) {
  const logLevel = yield* GlobalFlag.LogLevel;
  const config = yield* resolveCliAuthConfig(flags, logLevel);
  return yield* run.pipe(Effect.provide(Layer.merge(layer(config), ServerConfig.layer(config))));
});

const nowFlag = Flag.Boolean("now").pipe(
  Flag.withDescription(
    "Restart at once and stop running agents and terminals. Without it, the service restarts when they end.",
  ),
  Flag.withDefault(false),
);

const serviceReconcileFlags = {
  ...projectLocationFlags,
  now: nowFlag,
  allowDowngrade: Flag.Boolean("allow-downgrade").pipe(
    Flag.withDescription("Allow replacing a newer installed service with this older CLI version."),
    Flag.withDefault(false),
  ),
};

const serviceInstallCommand = Command.make("install", serviceReconcileFlags).pipe(
  Command.withDescription(
    "Install Fox as a background service for this user. `fox-app up` also chooses how your other devices reach it.",
  ),
  Command.withHandler((flags) =>
    runServiceCommand(
      flags,
      Effect.gen(function* () {
        const progress = createUpdateProgress();
        const result = yield* reconcileService({
          allowDowngrade: flags.allowDowngrade,
          now: flags.now,
          onProgress: progress.report,
        }).pipe(Effect.ensuring(Effect.sync(progress.finish)));
        if (!result.changed) {
          yield* Console.log(
            `Fox service is already installed with t3@${packageJson.version} (${yield* resolveEntryPath}).`,
          );
          return;
        }
        yield* Console.log(
          formatServiceChange(
            result,
            yield* resolveHostCliHint("service install", flags.baseDir, ["--now"]),
          ),
        );
        if (!result.previouslyInstalled) {
          const upCommand = yield* resolveHostCliHint("up", flags.baseDir);
          yield* Console.log(`Run \`${upCommand}\` to choose how your other devices reach it.`);
        }
      }),
    ),
  ),
);

const serviceUpdateCommand = Command.make("update", serviceReconcileFlags).pipe(
  Command.withDescription("Deprecated. Run `fox-app update` to move to a newer release."),
  Command.unlisted,
  Command.withHandler((flags) =>
    runServiceCommand(
      flags,
      Effect.gen(function* () {
        yield* Console.log(
          "`fox-app service update` is deprecated: run `fox-app update` to move to a newer release, or `fox-app service install` to repair the service. Repairing now.",
        );
        const result = yield* reconcileService({
          allowDowngrade: flags.allowDowngrade,
          now: flags.now,
        });
        if (!result.changed) {
          yield* Console.log(
            `Fox service is already using t3@${packageJson.version} (${yield* resolveEntryPath}).`,
          );
          return;
        }
        yield* Console.log(
          formatServiceChange(
            result,
            yield* resolveHostCliHint("service install", flags.baseDir, ["--now"]),
          ),
        );
      }),
    ),
  ),
);

const serviceRestartCommand = Command.make("restart", {
  ...projectLocationFlags,
  now: nowFlag,
}).pipe(
  Command.withDescription(
    "Restart the background service. Picks up a version installed by `fox-app update` that was not restarted at the time.",
  ),
  Command.withHandler((flags) =>
    runServiceCommand(
      flags,
      Effect.gen(function* () {
        const service = yield* BootService.BootService;
        const status = yield* service.status;
        const result = yield* restartService(flags.now);
        if (result._tag === "Waiting") {
          const nowCommand = yield* resolveHostCliHint("service restart", flags.baseDir, ["--now"]);
          yield* Console.log(
            describeWaitingSwitch({ ...result, targetVersion: undefined, nowCommand }),
          );
          return;
        }
        const { outcome } = result;
        const onVersion =
          status.installedVersion === undefined ? "" : ` on t3@${status.installedVersion}`;
        yield* Console.log(
          outcome === "restarted"
            ? `Restarted the Fox service${onVersion}.`
            : outcome === "queued"
              ? `Queued a restart of the Fox service${onVersion}. This session runs inside the service and disconnects when it goes down.\nLogs: ${status.logPath}`
              : status.otherBaseDir !== undefined
                ? `The Fox service serves ${status.otherBaseDir}, so it was not restarted. Pass \`${BootService.formatBootServiceBaseDirOption(status.otherBaseDir)}\` to restart it.`
                : status.installed
                  ? `A Fox service definition was found, but its T3 home could not be determined, so it was not restarted. Check ${status.unitPath}.`
                  : "Fox service is not installed.",
        );
      }),
    ),
  ),
);

const serviceUninstallCommand = Command.make("uninstall", {
  ...projectLocationFlags,
  keepTerminals: Flag.Boolean("keep-terminals").pipe(
    Flag.withDescription("Leave the shells of a terminal host running for the next Fox server."),
    Flag.withDefault(false),
  ),
}).pipe(
  Command.withDescription("Stop and remove the Fox background service."),
  Command.withHandler((flags) =>
    runServiceCommand(
      flags,
      Effect.gen(function* () {
        const service = yield* BootService.BootService;
        const removed = yield* service.uninstall;
        if (removed && !flags.keepTerminals) {
          yield* endHostedTerminals((yield* ServerConfig.ServerConfig).stateDir);
        }
        yield* Console.log(removed ? "Removed the Fox service." : "Fox service is not installed.");
      }),
    ),
  ),
);

const serviceStatusCommand = Command.make("status", projectLocationFlags).pipe(
  Command.withDescription("Show whether the Fox background service is installed."),
  Command.withHandler((flags) =>
    runServiceCommand(
      flags,
      Effect.gen(function* () {
        const service = yield* BootService.BootService;
        const path = yield* Path.Path;
        const status = yield* service.status;
        const protection =
          status.installed && (yield* HostProcess.Platform) === "linux"
            ? yield* ServiceProtection.readProtection(path.dirname(status.unitPath)).pipe(
                Effect.provide(ProcessRunner.layer),
              )
            : undefined;
        const commands = {
          install: yield* resolveHostCliHint("service install", flags.baseDir),
          restart: yield* resolveHostCliHint("service restart", flags.baseDir),
          update: yield* resolveHostCliHint("update", flags.baseDir, [
            status.installedVersion ?? packageJson.version,
          ]),
        };
        yield* Console.log(formatServiceStatus(status, packageJson.version, commands, protection));
      }),
    ),
  ),
);

const formatDropIns = (dropIns: ReadonlyArray<ServiceProtection.DropIn>) =>
  dropIns.map(
    ({ path, contents }) => `  ${path}: ${contents.trimEnd().split("\n").slice(1).join(" ")}`,
  );

const confirm = (yes: boolean, message: string) =>
  yes ? Effect.succeed(true) : Prompt.run(Prompt.Confirm({ message, initial: false }));

const serviceProtectCommand = Command.make("protect", {
  ...projectLocationFlags,
  undo: Flag.Boolean("undo").pipe(
    Flag.withDescription("Remove the protection this command set up."),
    Flag.withDefault(false),
  ),
  yes: Flag.Boolean("yes").pipe(
    Flag.withDescription("Answer yes to every question, including SSH and Tailscale."),
    Flag.withDefault(false),
  ),
}).pipe(
  Command.withDescription(
    "Protect the Fox server from agents under memory pressure (Linux with systemd). Asks for sudo.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const unsupported = "Service protection needs Linux with systemd.";
      if ((yield* HostProcess.Platform) !== "linux") return yield* Console.log(unsupported);
      // Before resolving config, which creates T3 directories that root would then own.
      if ((yield* HostProcess.UserId) === 0) {
        return yield* Console.log(
          "Run `fox-app service protect` as the user that runs Fox, without sudo. It asks for sudo when it needs root.",
        );
      }
      return yield* runServiceCommand(
        flags,
        Effect.gen(function* () {
          const uid = yield* HostProcess.UserId;
          const remote = yield* ServiceProtection.detectRemoteAccessUnits;
          const { unitPath } = yield* (yield* BootService.BootService).status;
          if (uid === undefined || remote === undefined || unitPath === "") {
            return yield* Console.log(unsupported);
          }
          const userUnitDir = (yield* Path.Path).dirname(unitPath);
          const restart = yield* resolveHostCliHint("service restart", flags.baseDir);

          if (flags.undo) {
            const installed = yield* ServiceProtection.installedProtection(
              ServiceProtection.protectionPlan({
                uid,
                userUnitDir,
                remoteAccessUnits: ServiceProtection.REMOTE_ACCESS_UNITS,
              }),
            );
            if (installed === undefined) {
              return yield* Console.log("Fox service protection is not set up.");
            }
            yield* Console.log(
              [
                "Removes:",
                ...[...installed.system, ...installed.user, installed.managerDefaults].map(
                  ({ path, shared }) =>
                    `  ${path}${shared === true ? " (kept while another user is protected)" : ""}`,
                ),
              ].join("\n"),
            );
            if (!(yield* confirm(flags.yes, "Remove Fox service protection?"))) return;
            yield* ServiceProtection.removeProtection(installed);
            return yield* Console.log(
              `Removed Fox service protection. The server's OOM score returns to normal after \`${restart}\`.`,
            );
          }

          yield* Console.log(
            [
              "Keeps Fox running when agents fill this machine's memory:",
              "  - reserves memory for the Fox server, so the kernel takes memory from agents first",
              "  - makes the out-of-memory killer pick agents before the server",
              "It adds systemd drop-in files and changes nothing else. Undo with `fox-app service protect --undo`.",
            ].join("\n"),
          );
          const names = remote.map((unit) => unit.replace(/\.service$/, "")).join(" and ");
          const protectRemote =
            remote.length > 0 &&
            (yield* confirm(
              flags.yes,
              `Also protect ${names} so you can still reach this machine under memory pressure?`,
            ));
          const plan = ServiceProtection.protectionPlan({
            uid,
            userUnitDir,
            remoteAccessUnits: protectRemote ? remote : [],
          });
          yield* Console.log(
            [
              "Drop-ins it writes, as root through sudo:",
              ...formatDropIns(plan.system),
              "As you:",
              ...formatDropIns([plan.managerDefaults, ...plan.user]),
            ].join("\n"),
          );
          const memoryController = yield* ServiceProtection.memoryControllerAvailable;
          if (!memoryController) {
            yield* Console.log(`Only the OOM scores can apply: ${MEMORY_CONTROLLER_DISABLED}`);
          }
          if (!(yield* confirm(flags.yes, "Apply these settings?"))) return;
          yield* ServiceProtection.applyProtection(plan);
          yield* Console.log(
            memoryController
              ? `Protected Fox. Memory protection applies now; the server takes its OOM score after \`${restart}\`. Undo with \`fox-app service protect --undo\`.`
              : `Protected Fox's OOM score; the server takes it after \`${restart}\`. Memory protection applies once the kernel's memory controller is enabled. Undo with \`fox-app service protect --undo\`.`,
          );
        }).pipe(Effect.provide(ProcessRunner.layer)),
      );
    }),
  ),
);

export const serviceCommand = Command.make("service").pipe(
  Command.withDescription("Manage the Fox background service."),
  Command.withSubcommands([
    serviceInstallCommand,
    serviceRestartCommand,
    serviceUninstallCommand,
    serviceStatusCommand,
    serviceProtectCommand,
    serviceUpdateCommand,
    appServiceCommand,
  ]),
);
