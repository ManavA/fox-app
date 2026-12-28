import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { DesktopServiceOutcome } from "@t3tools/contracts/desktopBootstrap";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as GlobalFlag from "effect/cli/GlobalFlag";

import packageJson from "../../package.json" with { type: "json" };
import {
  type AppRuntimeSource,
  isAppRuntimeCurrent,
  resolveAppRuntimeSource,
} from "../cloud/appRuntime.ts";
import * as BootService from "../cloud/bootService.ts";
import { ensureDesktopServiceSecret } from "../cloud/desktopServiceSecret.ts";
import { pinnedRuntimePaths } from "../cloud/pinnedRuntime.ts";
import { compareExactServiceVersions } from "../cloud/serviceProtocol.ts";
import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import { projectLocationFlags, resolveCliAuthConfig } from "./config.ts";
import { resolveEntryPath } from "./invocation.ts";
import { readServiceEnv, writeServiceEnv } from "./serviceEnv.ts";

const encodeOutcome = Schema.encodeEffect(Schema.fromJsonString(DesktopServiceOutcome));

/**
 * Makes the service run this app's build with these settings. With `check` it changes nothing and
 * only says whether it would.
 */
export const reconcileAppService = Effect.fn("cli.app_service.reconcile")(function* (input: {
  readonly source: AppRuntimeSource;
  readonly environment: Readonly<Record<string, string>>;
  readonly check: boolean;
}): Effect.fn.Return<
  DesktopServiceOutcome["outcome"],
  | BootService.BootServiceError
  | Effect.Error<ReturnType<typeof readServiceEnv>>
  | Effect.Error<ReturnType<typeof writeServiceEnv>>
  | Effect.Error<ReturnType<typeof ensureDesktopServiceSecret>>,
  | BootService.BootService
  | ServerConfig.ServerConfig
  | Effect.Services<ReturnType<typeof ensureDesktopServiceSecret>>
> {
  const { baseDir, secretsDir } = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  const service = yield* BootService.BootService;
  const status = yield* service.status;
  if (
    status.installed &&
    status.otherBaseDir === undefined &&
    status.installedVersion !== undefined &&
    compareExactServiceVersions(status.installedVersion, packageJson.version) > 0
  ) {
    return "newer";
  }
  const paths = pinnedRuntimePaths(path, baseDir, packageJson.version, yield* HostProcess.Platform);
  const { entries } = yield* readServiceEnv(baseDir);
  const current =
    status.installed &&
    status.current &&
    Object.entries(input.environment).every(([key, value]) => entries[key] === value) &&
    (yield* isAppRuntimeCurrent(paths, input.source));
  if (input.check) return current ? "current" : "outdated";
  const newSecret = yield* ensureDesktopServiceSecret(secretsDir);
  if (current && !newSecret) return "current";
  yield* writeServiceEnv(baseDir, input.environment);
  yield* service.install();
  return "installed";
});

/** For the desktop app, which runs it with its own executable and reads the line it prints. */
export const appServiceCommand = Command.make("app", {
  ...projectLocationFlags,
  host: Flag.String("host"),
  port: Flag.Int("port"),
  tailscaleServe: Flag.Boolean("tailscale-serve").pipe(Flag.withDefault(false)),
  tailscaleServePort: Flag.Int("tailscale-serve-port").pipe(Flag.withDefault(443)),
  hostScope: Flag.String("host-scope").pipe(Flag.withDefault("")),
  check: Flag.Boolean("check").pipe(Flag.withDefault(false)),
}).pipe(
  Command.withDescription("Run this desktop app's server as the background service."),
  Command.unlisted,
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const config = yield* resolveCliAuthConfig(flags, yield* GlobalFlag.LogLevel, {
        quietLogs: true,
      });
      const source = yield* resolveAppRuntimeSource({
        execPath: yield* HostProcess.ExecutablePath,
        entryPath: yield* resolveEntryPath,
      });
      const outcome = yield* reconcileAppService({
        source,
        check: flags.check,
        environment: {
          T3CODE_HOST: flags.host,
          T3CODE_PORT: String(flags.port),
          T3CODE_TAILSCALE_SERVE: String(flags.tailscaleServe),
          T3CODE_TAILSCALE_SERVE_PORT: String(flags.tailscaleServePort),
          ...(flags.hostScope === "" ? {} : { T3CODE_DESKTOP_HOST_SCOPE: flags.hostScope }),
        },
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            ServerConfig.layer(config),
            NodeCrypto.layerSecureRandom,
            BootService.layer({
              baseDir: config.baseDir,
              logsDir: config.logsDir,
              cliVersion: packageJson.version,
              appRuntime: source,
            }).pipe(Layer.provide(ProcessRunner.layer)),
          ),
        ),
      );
      yield* Console.log(yield* encodeOutcome({ outcome }));
    }),
  ),
);
