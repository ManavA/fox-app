import type {
  CheckDshInput,
  CheckDshResult,
  SaveDshInput,
  SaveDshResult,
} from "@t3tools/contracts/dsh";
import { ModelVendorError } from "@t3tools/contracts/modelVendor";
import {
  ProviderDriverKind,
  type ProviderInstanceConfig,
  ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as AcpRegistrySupport from "@t3tools/provider-acp-registry/server/AcpRegistrySupport";
import {
  checkDshVersion,
  dshHasAccount,
  dshHasKey,
} from "@t3tools/provider-acp-registry/server/dshAcp";
import { probeAcpRegistryConfiguration } from "@t3tools/provider-acp-registry/server";
import { AcpRegistrySettings } from "@t3tools/provider-acp-registry/settings";
import { DSH_KEY_VARIABLE, DSH_LABEL, dshInstanceConfig, isDshConfig } from "@t3tools/shared/dsh";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerSettingsModule from "../serverSettings.ts";
import * as ModelVendors from "./ModelVendors.ts";

const ACP_DRIVER = ProviderDriverKind.make("acpRegistry");
const decodeSettings = Schema.decodeUnknownEffect(AcpRegistrySettings);

/** Adds DeepSeek Harness (dsh) as a provider: finds the command, checks a key, saves both. */
export class DshSetup extends Context.Service<
  DshSetup,
  {
    readonly check: (input: CheckDshInput) => Effect.Effect<CheckDshResult, ModelVendorError>;
    readonly save: (input: SaveDshInput) => Effect.Effect<SaveDshResult, ModelVendorError>;
  }
>()("t3/provider/DshSetup") {}

const isDshInstance = (instance: ProviderInstanceConfig | undefined) =>
  instance?.driver === ACP_DRIVER && isDshConfig(instance.config);

const make = Effect.gen(function* () {
  const settingsService = yield* ServerSettingsModule.ServerSettingsService;
  const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
  const modelVendors = yield* ModelVendors.ModelVendors;
  const hostEnvironment = yield* HostProcess.Environment;
  const homeDirectory = yield* HostProcess.HomeDirectory;
  const services = yield* Effect.context<
    ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path
  >();

  const readSettings = settingsService.getSettings.pipe(
    Effect.tapError((error) =>
      Effect.logWarning("Couldn't read settings for dsh.", { errorTag: error._tag }),
    ),
    Effect.mapError(
      () =>
        new ModelVendorError({
          reason: "notSaved",
          detail: "Couldn't read this environment's settings.",
        }),
    ),
  );

  const findInstance = Effect.fnUntraced(function* (
    settings: ServerSettings,
    requested: ProviderInstanceId | undefined,
  ) {
    if (requested === undefined) {
      const found = Object.entries(settings.providerInstances).find(([, instance]) =>
        isDshInstance(instance),
      );
      return found && { instanceId: ProviderInstanceId.make(found[0]), instance: found[1] };
    }
    const instance = settings.providerInstances[requested];
    if (instance === undefined || !isDshInstance(instance)) {
      return yield* new ModelVendorError({
        reason: "unknownInstance",
        detail: `That ${DSH_LABEL} provider no longer exists.`,
      });
    }
    return { instanceId: requested, instance };
  });

  /** A saved key counts as set without being read, since a secret provider may ask to unlock. */
  const instanceEnvironment = (instance: ProviderInstanceConfig | undefined) => ({
    ...hostEnvironment,
    ...Object.fromEntries(
      (instance?.environment ?? []).map(({ name, value }) => [
        name,
        typeof value === "string" ? value : "saved",
      ]),
    ),
  });
  const hasAccount = (
    instanceId: ProviderInstanceId,
    settings: AcpRegistrySettings,
    environment: NodeJS.ProcessEnv,
  ) =>
    probeAcpRegistryConfiguration({ instanceId, settings, cwd: homeDirectory, environment }).pipe(
      Effect.map(({ probe }) => dshHasAccount(probe.models)),
      Effect.provide(services),
      Effect.provideService(AcpRegistrySupport.AcpRegistryCatalog, catalog),
      Effect.provideService(HostProcess.HomeDirectory, homeDirectory),
      Effect.orElseSucceed(() => false),
    );

  const hasKey = (environment: NodeJS.ProcessEnv) =>
    dshHasKey(environment, homeDirectory).pipe(Effect.provide(services));

  const installedVersion = (
    decoded: Option.Option<AcpRegistrySettings>,
    environment: NodeJS.ProcessEnv,
  ) =>
    Effect.flatMap(Effect.fromOption(decoded), (settings) =>
      catalog
        .resolve(settings, homeDirectory, environment)
        .pipe(Effect.flatMap(({ spawn }) => checkDshVersion(spawn, settings))),
    ).pipe(
      Effect.scoped,
      Effect.provide(services),
      Effect.orElseSucceed(() => ({ status: "notInstalled" as const })),
    );
  const check = Effect.fn("DshSetup.check")(function* (input: CheckDshInput) {
    const found = yield* findInstance(yield* readSettings, input.instanceId);
    const environment = instanceEnvironment(found?.instance);
    const decoded = yield* decodeSettings(found?.instance.config ?? dshInstanceConfig()).pipe(
      Effect.option,
    );
    const version = yield* installedVersion(decoded, environment);
    const signedIn =
      version.status === "ok" &&
      decoded._tag === "Some" &&
      (yield* hasAccount(
        found?.instanceId ?? ProviderInstanceId.make("dsh"),
        decoded.value,
        environment,
      ));
    return {
      status: version.status,
      ...("version" in version ? { version: version.version } : {}),
      ...(found === undefined ? {} : { instanceId: found.instanceId }),
      hasKey: yield* hasKey(environment),
      ...(signedIn ? { hasAccount: true } : {}),
    };
  });

  const newInstanceId = (settings: ServerSettings) => {
    const taken = (id: string) =>
      Object.hasOwn(settings.providerInstances, id) || Object.hasOwn(settings.textGenerators, id);
    let id = "dsh";
    for (let suffix = 2; taken(id); suffix += 1) id = `dsh_${suffix}`;
    return ProviderInstanceId.make(id);
  };

  const save = Effect.fn("DshSetup.save")(function* (input: SaveDshInput) {
    const settings = yield* readSettings;
    const found = yield* findInstance(settings, input.instanceId);
    const { key } = input;
    let noCredit = false;
    if (key !== undefined) {
      const { status } = yield* modelVendors.check({ vendor: "deepseek", key });
      if (status === "wrongKey" || status === "unreachable") {
        return yield* new ModelVendorError({
          reason: status,
          detail:
            status === "wrongKey"
              ? "DeepSeek didn't accept this key. Run dsh web to sign in and use a DeepSeek account model, or enter a different API key."
              : "Couldn't reach DeepSeek. Check your internet connection and try again.",
        });
      }
      noCredit = status === "noCredit";
    } else if (input.installedOnly) {
      const decoded = yield* decodeSettings(found?.instance.config ?? dshInstanceConfig()).pipe(
        Effect.option,
      );
      const version = yield* installedVersion(decoded, instanceEnvironment(found?.instance));
      if (version.status !== "ok") {
        return yield* new ModelVendorError({
          reason: "notSaved",
          detail: "DeepSeek is unavailable.",
        });
      }
    } else if (!(yield* hasKey(instanceEnvironment(found?.instance)))) {
      const available = yield* check(input);
      if (!available.hasAccount) {
        return yield* new ModelVendorError({
          reason: "noKey",
          detail: "Run dsh web to sign in, or enter a DeepSeek API key.",
        });
      }
    }
    const instanceId = found?.instanceId ?? newInstanceId(settings);
    const instance: ProviderInstanceConfig = {
      ...(found?.instance ?? {
        driver: ACP_DRIVER,
        displayName: DSH_LABEL,
        config: dshInstanceConfig(),
      }),
      enabled: true,
      ...(key === undefined
        ? {}
        : {
            environment: [
              ...(found?.instance.environment ?? []).filter(
                ({ name }) => name !== DSH_KEY_VARIABLE,
              ),
              { name: DSH_KEY_VARIABLE, value: key, sensitive: true },
            ],
          }),
    };
    yield* settingsService
      .updateProviderInstance({
        operation: found === undefined ? "create" : "upsert",
        instanceId,
        instance,
      })
      .pipe(
        Effect.tapError((error) =>
          Effect.logWarning("Couldn't save dsh.", { errorTag: error._tag }),
        ),
        Effect.mapError(
          () =>
            new ModelVendorError({
              reason: "notSaved",
              detail: `Couldn't save ${DSH_LABEL}. Your organization may not allow it, or Fox can't write its settings.`,
            }),
        ),
      );
    return { instanceId, noCredit };
  });

  return DshSetup.of({ check, save });
});

export const layer = Layer.effect(DshSetup, make);
