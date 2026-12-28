import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import * as ComputerApproval from "./ComputerApproval.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const layer = (baseDir: string, options: { click: boolean; keyring: string }) =>
  Layer.mergeAll(
    NodeServices.layer,
    DesktopEnvironment.layer({
      dirname: "/repo/apps/desktop/src",
      homeDirectory: baseDir,
      platform: "linux",
      processArch: "x64",
      appVersion: "1.2.3",
      appPath: "/repo",
      isPackaged: true,
      resourcesPath: "/missing/resources",
      runningUnderArm64Translation: false,
    }).pipe(
      Layer.provide(
        Layer.mergeAll(NodeServices.layer, DesktopConfig.layerTest({ T3CODE_HOME: baseDir })),
      ),
    ),
    Layer.succeed(ElectronSafeStorage.ElectronSafeStorage, {
      isEncryptionAvailable: Effect.succeed(true),
      encryptString: (value) => Effect.succeed(encoder.encode(`sealed ${value}`)),
      decryptString: (value) => {
        const text = decoder.decode(value);
        return text.startsWith("sealed ")
          ? Effect.succeed(text.slice("sealed ".length))
          : Effect.fail(
              new ElectronSafeStorage.ElectronSafeStorageDecryptError({ cause: "not sealed" }),
            );
      },
      selectedStorageBackend: Effect.succeedSome(options.keyring),
    }),
  );

const inFolder = <A, E, R>(use: (folder: string) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    return yield* use(yield* files.makeTempDirectoryScoped());
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

const start = (
  folder: string,
  options: { click: boolean; keyring: string },
  name: "computer-control" | "super-agent" = "computer-control",
  warnings: Array<string> = [],
) =>
  ComputerApproval.make(
    name,
    Effect.succeed(options.click),
    Effect.sync(() => void warnings.push(name)),
  ).pipe(Effect.provide(layer(folder, options)));

it.effect("remembers a yes across starts until it is turned off", () =>
  inFolder((folder) =>
    Effect.gen(function* () {
      const yes = { click: true, keyring: "kwallet6" };
      const first = yield* start(folder, yes);
      expect(yield* first.read).toBe(false);
      expect(yield* first.ask).toBe(true);
      const second = yield* start(folder, yes);
      expect(yield* second.read).toBe(true);
      yield* second.forget;
      expect(yield* second.read).toBe(false);
      expect(yield* (yield* start(folder, yes)).read).toBe(false);
    }),
  ),
);

it.effect("does not take a yes to computer control as a yes to Super agent mode", () =>
  inFolder((folder) =>
    Effect.gen(function* () {
      const yes = { click: true, keyring: "kwallet6" };
      yield* (yield* start(folder, yes)).ask;
      const environment = yield* DesktopEnvironment.DesktopEnvironment.pipe(
        Effect.provide(layer(folder, yes)),
      );
      const files = yield* FileSystem.FileSystem;
      const file = (name: string) => `${environment.stateDir}/${name}-approval.bin`;
      yield* files.copyFile(file("computer-control"), file("super-agent"));
      const superAgent = yield* start(folder, yes, "super-agent");
      expect(yield* superAgent.read).toBe(false);
      expect(yield* superAgent.ask).toBe(true);
      expect(yield* (yield* start(folder, yes, "super-agent")).read).toBe(true);
    }),
  ),
);

it.effect("tells the person when a kept yes could not be deleted, and stays off", () =>
  inFolder((folder) =>
    Effect.gen(function* () {
      const yes = { click: true, keyring: "kwallet6" };
      const warnings: Array<string> = [];
      const approval = yield* start(folder, yes, "super-agent", warnings);
      yield* approval.ask;
      const { stateDir } = yield* DesktopEnvironment.DesktopEnvironment.pipe(
        Effect.provide(layer(folder, yes)),
      );
      const files = yield* FileSystem.FileSystem;
      yield* files.chmod(stateDir, 0o500);
      yield* approval.forget;
      yield* files.chmod(stateDir, 0o700);
      expect(warnings).toEqual(["super-agent"]);
      expect(yield* approval.read).toBe(false);
    }),
  ),
);

it.effect("treats Cancel as no", () =>
  inFolder((folder) =>
    Effect.gen(function* () {
      const approval = yield* start(folder, { click: false, keyring: "kwallet6" });
      expect(yield* approval.ask).toBe(false);
      expect(yield* approval.read).toBe(false);
    }),
  ),
);

it.effect("keeps nothing on disk without a real keyring, and ignores a forged file", () =>
  inFolder((folder) =>
    Effect.gen(function* () {
      const plain = { click: true, keyring: "basic_text" };
      const first = yield* start(folder, plain);
      expect(yield* first.ask).toBe(true);
      expect(yield* first.read).toBe(true);
      expect(yield* (yield* start(folder, plain)).read).toBe(false);

      const files = yield* FileSystem.FileSystem;
      const environment = yield* DesktopEnvironment.DesktopEnvironment.pipe(
        Effect.provide(layer(folder, plain)),
      );
      const file = `${environment.stateDir}/computer-control-approval.bin`;
      yield* files.makeDirectory(environment.stateDir, { recursive: true });
      yield* files.writeFileString(file, "computer-control:approved");
      expect(yield* (yield* start(folder, { click: true, keyring: "kwallet6" })).read).toBe(false);
    }),
  ),
);

it.effect("asks nothing after a yes on the page, once and only for a moment", () =>
  inFolder((folder) =>
    Effect.gen(function* () {
      const approval = yield* start(folder, { click: false, keyring: "kwallet6" });
      yield* approval.allowFromPage;
      expect(yield* approval.read).toBe(false);
      expect(yield* approval.ask).toBe(true);
      yield* approval.forget;
      expect(yield* approval.ask).toBe(false);
      yield* approval.allowFromPage;
      yield* TestClock.adjust("11 seconds");
      expect(yield* approval.ask).toBe(false);
    }),
  ),
);
