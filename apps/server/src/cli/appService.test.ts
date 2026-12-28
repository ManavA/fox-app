import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import packageJson from "../../package.json" with { type: "json" };
import * as BootService from "../cloud/bootService.ts";
import { readDesktopServiceSecret } from "../cloud/desktopServiceSecret.ts";
import { pinnedRuntimePaths } from "../cloud/pinnedRuntime.ts";
import * as ServerConfig from "../config.ts";
import { reconcileAppService } from "./appService.ts";
import { readServiceEnv } from "./serviceEnv.ts";

const source = { appDir: "/Fox.app", executable: "fox", entry: "bin.mjs", build: "new" };
const environment = { T3CODE_HOST: "127.0.0.1", T3CODE_PORT: "45123" };

it.layer(
  Layer.mergeAll(
    NodeServices.layer,
    NodeCrypto.layerSecureRandom,
    ServerConfig.layerTest(process.cwd(), { prefix: "app-service-test-" }).pipe(
      Layer.provide(NodeServices.layer),
    ),
  ),
)("desktop app service", (it) => {
  it.effect("replaces an older build and settings, and never a newer service", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { baseDir, secretsDir } = yield* ServerConfig.ServerConfig;
      const { versionDir } = pinnedRuntimePaths(
        path,
        baseDir,
        packageJson.version,
        yield* HostProcess.Platform,
      );
      yield* fs.makeDirectory(versionDir, { recursive: true });
      yield* fs.writeFileString(path.join(versionDir, ".app-build"), "old");
      let installs = 0;
      const reconcile = (check: boolean, installedVersion: string = packageJson.version) =>
        reconcileAppService({ source, environment, check }).pipe(
          Effect.provideService(
            BootService.BootService,
            BootService.BootService.of({
              status: Effect.succeed({
                supported: true,
                installed: true,
                current: true,
                installedVersion,
                unitPath: "",
                logPath: "",
              }),
              withStopped: (operation) => operation,
              restart: Effect.succeed("restarted"),
              uninstall: Effect.succeed(true),
              install: () =>
                fs.writeFileString(path.join(versionDir, ".app-build"), source.build).pipe(
                  Effect.orDie,
                  Effect.map(() => {
                    installs++;
                    return { program: [], baseDir, unitPath: "", logPath: "" };
                  }),
                ),
            }),
          ),
        );

      expect(yield* reconcile(false, "999.0.0")).toBe("newer");
      expect(yield* reconcile(true)).toBe("outdated");
      expect(installs).toBe(0);
      expect(yield* reconcile(false)).toBe("installed");
      expect((yield* readServiceEnv(baseDir)).entries).toMatchObject(environment);
      expect(yield* readDesktopServiceSecret(secretsDir)).toMatch(/^[0-9a-f]{64}$/);
      expect(yield* reconcile(false)).toBe("current");
      expect(installs).toBe(1);
    }),
  );
});
