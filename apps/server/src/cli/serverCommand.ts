import {
  NATIVE_ENGINE_KEEP_FILE,
  NATIVE_ENGINE_STOP_FILE,
  SERVER_EXIT_CODE_INCOMPATIBLE_DATABASE,
} from "@t3tools/contracts/desktopBootstrap";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { formatNewerDatabase } from "@t3tools/shared/databaseUse";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as References from "effect/References";
import * as Runtime from "effect/Runtime";
import * as Schema from "effect/Schema";
import * as Command from "effect/cli/Command";
import * as GlobalFlag from "effect/cli/GlobalFlag";
import * as CliError from "effect/cli/CliError";

import { awaitServiceLauncherStop } from "../cloud/serviceLauncherClient.ts";
import * as ServerConfig from "../config.ts";
import { stopOnLauncherLoss } from "../launcherWatch.ts";
import { NewerDatabaseError } from "../persistence/databaseUse.ts";
import * as ProcessRunner from "../processRunner.ts";
import { readPersistedServerRuntimeState } from "../serverRuntimeState.ts";
import { runServer } from "../serverStartup.ts";
import * as AutomaticPort from "./automaticPort.ts";
import {
  type CliServerFlags,
  normalizeServerCwdArgument,
  resolveServerConfig,
  sharedServerCommandFlags,
} from "./config.ts";
import { markServerRunning } from "./serverStop.ts";

const encodeCommand = Schema.encodeEffect(Schema.fromJsonString(Schema.String));

class IncompatibleDatabaseError extends Schema.TaggedError<IncompatibleDatabaseError>()(
  "IncompatibleDatabaseError",
  { cause: Schema.Defect() },
) {
  override readonly [Runtime.errorExitCode] = SERVER_EXIT_CODE_INCOMPATIBLE_DATABASE;
  override get message() {
    return "This build cannot use the database's migration history.";
  }
  override get [CliError.userMessage]() {
    return this.cause instanceof Error ? this.cause.message : this.message;
  }
}

// The file belongs to the same OS user as the home. An old request can never stop a new owner.
const awaitNativeStop = Effect.fn("server.awaitNativeStop")(function* (
  config: ServerConfig.ServerConfig["Service"],
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let request: string | undefined;
  while (true) {
    yield* Effect.sleep("1 second");
    if (request === undefined) {
      const state = yield* readPersistedServerRuntimeState(config.serverRuntimeStatePath).pipe(
        Effect.orElseSucceed(() => Option.none()),
      );
      if (Option.isNone(state) || state.value.pid !== process.pid || !state.value.ownerId) continue;
      request = path.join(config.stateDir, `${NATIVE_ENGINE_STOP_FILE}-${state.value.ownerId}`);
    }
    if (yield* fs.exists(request).pipe(Effect.orElseSucceed(() => false))) {
      yield* fs.remove(request, { force: true }).pipe(Effect.ignore);
      return;
    }
  }
});

// Untraced: a span that lasts the whole process would parent everything the server does.
const runServerCommand = Effect.fnUntraced(
  function* (
    flags: CliServerFlags,
    options?: {
      readonly startupPresentation?: ServerConfig.StartupPresentation;
      readonly forceAutoBootstrapProjectFromCwd?: boolean;
      readonly rejectRunningServer?: boolean;
    },
  ) {
    // First: a supervisor can also stop the server while it is still starting.
    yield* markServerRunning;
    const platform = yield* HostProcess.Platform;
    // Before config resolution, which claims a port and creates directories. serverStartup.ts loads
    // the application later, while the login shell runs. Windows has no login shell to wait for, and
    // loading modules beside its registry PATH read can use up that read's timeout.
    const [DatabaseMaintenance] = yield* Effect.promise(() =>
      Promise.all([
        import("../persistence/DatabaseMaintenance.ts"),
        platform === "win32" ? import("../server.ts") : undefined,
      ]),
    );
    const logLevel = yield* GlobalFlag.LogLevel;
    const selectAutomaticPort = yield* AutomaticPort.make.pipe(Effect.provide(ProcessRunner.layer));
    const config = yield* resolveServerConfig(flags, logLevel, { ...options, selectAutomaticPort });
    // Stored project roots are trimmed, so bootstrapping here could open a sibling instead.
    if (config.autoBootstrapProjectFromCwd && config.cwd !== config.cwd.trimEnd()) {
      return yield* new CliError.UserError({
        cause:
          "Project paths cannot end in whitespace. Rename the folder or start Fox from another directory.",
      });
    }
    const run = Effect.raceFirst(
      DatabaseMaintenance.withReclaimOnExit(
        config,
        runServer.pipe(Effect.provideService(ServerConfig.ServerConfig, config)),
      ),
      awaitServiceLauncherStop().pipe(Effect.andThen(Effect.interrupt)),
    );
    const desktop = config.mode === "desktop" && config.desktopBootstrapToken !== undefined;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const keep = path.join(config.stateDir, `${NATIVE_ENGINE_KEEP_FILE}-${process.pid}`);
    const forgetKeep = fs.remove(keep, { force: true }).pipe(Effect.ignore);
    const keepRunning = fs.exists(keep).pipe(
      Effect.orElseSucceed(() => false),
      Effect.tap(() => forgetKeep),
    );
    if (desktop && config.desktopKeepWorking) yield* forgetKeep;
    const supervised = !desktop ? run : config.desktopKeepWorking
      ? Effect.raceFirst(
          stopOnLauncherLoss(run, { keepRunning }),
          awaitNativeStop(config).pipe(Effect.andThen(Effect.interrupt)),
        )
      : stopOnLauncherLoss(run);
    return yield* supervised.pipe(
      Effect.catchTags({
        MigrationError: (cause) => {
          if (cause.kind !== "BadState") return Effect.fail(cause);
          const refused = Effect.fail(new IncompatibleDatabaseError({ cause }));
          return desktop && cause instanceof NewerDatabaseError
            ? Console.error(formatNewerDatabase(cause.newer)).pipe(Effect.andThen(refused))
            : refused;
        },
      }),
    );
  },
  Effect.provideService(References.LogToStderr, false),
);

export const runDefaultServerCommand = Effect.fnUntraced(function* (flags: CliServerFlags) {
  if (Option.isSome(flags.cwd)) {
    const cwd = yield* normalizeServerCwdArgument(flags.cwd.value);
    const fs = yield* FileSystem.FileSystem;
    const platform = yield* HostProcess.Platform;
    const explicitPath =
      cwd === "." ||
      cwd === ".." ||
      cwd === "~" ||
      /[/\\]/.test(cwd) ||
      (platform === "win32" && /^[a-z]:/i.test(cwd));
    if (!explicitPath && (!(yield* fs.exists(cwd)) || (yield* fs.stat(cwd)).type !== "Directory")) {
      return yield* new CliError.UserError({
        cause: cwd,
        userMessage: `Unknown command ${yield* encodeCommand(cwd)}. Use "fox-app --help" for commands or an explicit path such as "fox-app ./my-project" for a new directory.`,
      });
    }
  }
  return yield* runServerCommand(flags, { rejectRunningServer: true });
});

export const startCommand = Command.make("start", { ...sharedServerCommandFlags }).pipe(
  Command.withDescription("Same as `fox-app`."),
  Command.unlisted,
  Command.withHandler((flags) => runServerCommand(flags, { rejectRunningServer: true })),
);

// Serve never bootstraps a project, so it does not offer the flag that asks for one.
const { autoBootstrapProjectFromCwd: _, ...serveCommandFlags } = sharedServerCommandFlags;

export const serveCommand = Command.make("serve", serveCommandFlags).pipe(
  Command.withShortDescription("Run Fox in this terminal, with no browser."),
  Command.withDescription(
    "Run Fox in this terminal without opening a browser, and print pairing details. The background service runs this too, without printing them: pair with `fox-app pair`. To set up access from your other devices, run `fox-app up`.",
  ),
  Command.withHandler((flags) =>
    runServerCommand(
      { ...flags, autoBootstrapProjectFromCwd: Option.none() },
      {
        startupPresentation: "headless",
        forceAutoBootstrapProjectFromCwd: false,
      },
    ),
  ),
);
