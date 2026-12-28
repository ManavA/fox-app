// oxlint-disable effecttsgo/node-builtin-import -- resolves the fake agent's path at module load
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { it } from "@effect/vitest";
import type { CheckModelVendorResult } from "@t3tools/contracts/modelVendor";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as AcpRegistrySupport from "@t3tools/provider-acp-registry/server/AcpRegistrySupport";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { expect } from "vite-plus/test";

import * as ServerSettings from "../serverSettings.ts";
import * as DshSetup from "./DshSetup.ts";
import * as ModelVendors from "./ModelVendors.ts";

const mockAgentPath = NodePath.join(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../../scripts/dsh-mock-agent.ts",
);
const dsh = ProviderInstanceId.make("dsh");
const manual = ProviderInstanceId.make("my_dsh");
const manualEntry = {
  driver: ProviderDriverKind.make("acpRegistry"),
  displayName: "Mine",
  enabled: false,
  environment: [{ name: "EXTRA", value: "kept", sensitive: false }],
  config: { source: "local", commandPath: "dsh", commandArgs: ["--profile", "acp", "--verbose"] },
};

/** A computer with or without dsh, whose DeepSeek answers every key the same way. */
const run = <A, E>(
  computer: {
    readonly version?: string;
    readonly account?: boolean;
    readonly key?: CheckModelVendorResult["status"];
    readonly saved?: Record<string, typeof manualEntry>;
  },
  test: Effect.Effect<A, E, DshSetup.DshSetup | ServerSettings.ServerSettingsService>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-dsh-setup-" });
    if (computer.version !== undefined) {
      const command = path.join(root, "dsh");
      yield* fs.writeFileString(
        command,
        `#!/bin/sh\nDSH_MOCK_VERSION=${computer.version} DSH_MOCK_ACCOUNT=${computer.account ? "1" : "0"} exec "${process.execPath}" "${mockAgentPath}" "$@"\n`,
      );
      yield* fs.chmod(command, 0o755);
    }
    const environment = { PATH: `${root}:/usr/bin:/bin`, DSH_HOME: path.join(root, "home") };
    const vendors = ModelVendors.ModelVendors.of({
      check: () => Effect.succeed({ status: computer.key ?? "ok", models: [] }),
      save: () => Effect.die("unused"),
    });
    return yield* test.pipe(
      Effect.provide(
        DshSetup.layer.pipe(
          Layer.provide(Layer.succeed(ModelVendors.ModelVendors, vendors)),
          Layer.provideMerge(
            ServerSettings.ServerSettingsService.layerTest({
              providerInstances: computer.saved ?? {},
            }),
          ),
          Layer.provide(Layer.succeed(HostProcess.Environment, environment)),
          Layer.provide(Layer.succeed(HostProcess.HomeDirectory, root)),
        ),
      ),
    );
  }).pipe(
    Effect.scoped,
    Effect.provide(
      AcpRegistrySupport.layerFromHost.pipe(
        Layer.provide(FetchHttpClient.layer),
        Layer.provideMerge(AdapterHarness.testLayer()),
      ),
    ),
  );

const check = Effect.flatMap(DshSetup.DshSetup, (setup) => setup.check({}));
const save = (key?: string) =>
  Effect.flatMap(DshSetup.DshSetup, (setup) => setup.save(key === undefined ? {} : { key }));
const savedInstances = Effect.flatMap(
  ServerSettings.ServerSettingsService,
  (service) => service.getSettings,
).pipe(Effect.map((settings) => settings.providerInstances));

it.live("adds an installed dsh as a chat without credentials", () =>
  run(
    { version: "0.3.0" },
    Effect.gen(function* () {
      const setup = yield* DshSetup.DshSetup;
      expect((yield* setup.save({ installedOnly: true })).instanceId).toBe(dsh);
      expect((yield* savedInstances)[dsh]?.enabled).toBe(true);
    }),
  ),
);

it.live("says whether dsh is missing, too old or ready", () =>
  Effect.gen(function* () {
    expect(yield* run({}, check)).toEqual({ status: "notInstalled", hasKey: false });
    expect(yield* run({ version: "0.1.1" }, check)).toEqual({
      status: "tooOld",
      version: "0.1.1",
      hasKey: false,
    });
    expect(yield* run({ version: "0.3.0" }, check)).toEqual({
      status: "ok",
      version: "0.3.0",
      hasKey: false,
    });
  }),
);

it.live("saves the advertised account without a key", () =>
  run(
    { version: "0.4.0-rc.1", account: true },
    Effect.gen(function* () {
      expect(yield* check).toMatchObject({ status: "ok", hasAccount: true, hasKey: false });
      expect(yield* save()).toEqual({ instanceId: dsh, noCredit: false });
      expect((yield* savedInstances)[dsh]?.environment ?? []).toEqual([]);
    }),
  ),
);

it.live("adds dsh once, with its key kept as a sensitive value", () =>
  run(
    { version: "0.3.0", key: "noCredit" },
    Effect.gen(function* () {
      expect(yield* save("made-up")).toEqual({ instanceId: dsh, noCredit: true });
      expect(yield* check).toMatchObject({ instanceId: dsh, hasKey: true });
      expect(yield* save("another")).toMatchObject({ instanceId: dsh });
      const instances = yield* savedInstances;
      expect(Object.keys(instances)).toEqual([dsh]);
      expect(instances[dsh]).toMatchObject({
        driver: "acpRegistry",
        enabled: true,
        environment: [{ name: "DEEPSEEK_API_KEY", value: "another", sensitive: true }],
        config: { source: "local", commandPath: "dsh", commandArgs: ["--profile", "acp"] },
      });
    }),
  ),
);

it.live("sets up a dsh that was added by hand instead of adding another", () =>
  run(
    { version: "0.3.0", saved: { [manual]: manualEntry } },
    Effect.gen(function* () {
      expect(yield* check).toMatchObject({ instanceId: manual, hasKey: false });
      yield* save("made-up");
      expect(yield* savedInstances).toMatchObject({
        [manual]: {
          displayName: "Mine",
          enabled: true,
          environment: [{ name: "EXTRA" }, { name: "DEEPSEEK_API_KEY", value: "made-up" }],
          config: manualEntry.config,
        },
      });
    }),
  ),
);

it.live.each([
  { status: "wrongKey" as const, key: "made-up", reason: "wrongKey" },
  { status: "unreachable" as const, key: "made-up", reason: "unreachable" },
  { status: "ok" as const, key: undefined, reason: "noKey" },
])("saves nothing when the answer is $reason", ({ status, key, reason }) =>
  run(
    { version: "0.3.0", key: status },
    Effect.gen(function* () {
      expect(yield* save(key).pipe(Effect.flip)).toMatchObject({ reason });
      expect(yield* savedInstances).toEqual({});
    }),
  ),
);
