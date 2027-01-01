import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import * as ComputerApproval from "./ComputerApproval.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

interface Options {
  readonly click: boolean;
  readonly keyring: string;
  /** Gives the computer macOS and this keychain. */
  readonly keychain?: ReturnType<typeof makeKeychain>;
}

const layer = (baseDir: string, options: Options) =>
  Layer.mergeAll(
    NodeServices.layer,
    DesktopEnvironment.layer({
      dirname: "/repo/apps/desktop/src",
      homeDirectory: baseDir,
      platform: options.keychain === undefined ? "linux" : "darwin",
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

/** Outlives each start of Fox, as the Mac's own does. */
const makeKeychain = () => {
  const items = new Map<string, string>();
  const asked: Array<string> = [];
  let made = 0;
  const state = { locked: false, isThePerson: true };
  const secrets: ComputerApproval.ApprovalSecrets = {
    renew: (name, reason) =>
      Effect.sync(() => {
        if (name === "super-agent") asked.push(reason);
        if (name === "super-agent" && !state.isThePerson)
          return { agreed: false, secret: undefined };
        if (state.locked) return { agreed: true, secret: undefined };
        const secret = `secret ${++made}`;
        items.set(name, secret);
        return { agreed: true, secret };
      }),
    matches: (name, secret) => Effect.sync(() => !state.locked && items.get(name) === secret),
    remove: (name) =>
      Effect.sync(() => {
        if (!state.locked) items.delete(name);
        return !state.locked;
      }),
  };
  return { items, asked, state, secrets };
};

const start = (
  folder: string,
  options: Options,
  name: "computer-control" | "super-agent" = "computer-control",
  warnings: Array<string> = [],
) =>
  ComputerApproval.make(
    name,
    () => Effect.succeed(options.click),
    Effect.sync(() => void warnings.push(name)),
    { secrets: options.keychain?.secrets, reason: Effect.succeed("turn it on") },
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
      const yes = { click: true, keyring: "kwallet6", keychain: makeKeychain() };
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
      const approval = yield* start(folder, yes, "computer-control", warnings);
      yield* approval.ask;
      const { stateDir } = yield* DesktopEnvironment.DesktopEnvironment.pipe(
        Effect.provide(layer(folder, yes)),
      );
      const files = yield* FileSystem.FileSystem;
      yield* files.chmod(`${stateDir}/computer-control-approval.bin`, 0o400);
      yield* files.chmod(stateDir, 0o500);
      yield* approval.forget;
      yield* files.chmod(stateDir, 0o700);
      expect(warnings).toEqual(["computer-control"]);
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

it.effect.each(["computer-control", "super-agent"] as const)(
  "counts no copy of a yes to %s after it was turned off on a Mac",
  (name) =>
    inFolder((folder) =>
      Effect.gen(function* () {
        const mac = { click: true, keyring: "", keychain: makeKeychain() };
        const files = yield* FileSystem.FileSystem;
        const { stateDir } = yield* DesktopEnvironment.DesktopEnvironment.pipe(
          Effect.provide(layer(folder, mac)),
        );
        const file = `${stateDir}/${name}-approval.bin`;
        yield* (yield* start(folder, mac, name)).ask;
        const copy = yield* files.readFile(file);
        const second = yield* start(folder, mac, name);
        expect(yield* second.read).toBe(true);
        expect(yield* second.untilQuit).toBe(false);
        yield* second.forget;
        yield* files.writeFile(file, copy);
        expect(yield* (yield* start(folder, mac, name)).read).toBe(false);
        yield* (yield* start(folder, mac, name)).ask;
        yield* files.writeFile(file, copy);
        expect(yield* (yield* start(folder, mac, name)).read).toBe(false);
        yield* files.writeFileString(file, `sealed ${name}:approved`);
        expect(yield* (yield* start(folder, mac, name)).read).toBe(false);
      }),
    ),
);

it.effect("stays off at the next start when neither the secret nor the file could be deleted", () =>
  inFolder((folder) =>
    Effect.gen(function* () {
      const mac = { click: true, keyring: "", keychain: makeKeychain() };
      const files = yield* FileSystem.FileSystem;
      const { stateDir } = yield* DesktopEnvironment.DesktopEnvironment.pipe(
        Effect.provide(layer(folder, mac)),
      );
      const file = `${stateDir}/super-agent-approval.bin`;
      const warnings: Array<string> = [];
      const approval = yield* start(folder, mac, "super-agent", warnings);
      yield* approval.ask;
      const copy = yield* files.readFile(file);
      mac.keychain.state.locked = true;
      yield* approval.forget;
      yield* files.writeFile(file, copy);
      mac.keychain.state.locked = false;
      expect(yield* (yield* start(folder, mac, "super-agent")).read).toBe(false);
      expect(mac.keychain.items.size).toBe(0);
      expect(warnings).toEqual([]);
      yield* (yield* start(folder, mac, "super-agent")).ask;
      expect(yield* (yield* start(folder, mac, "super-agent")).read).toBe(true);
    }),
  ),
);

it.effect("turns Super agent mode on only when the Mac says that it is the person", () =>
  inFolder((folder) =>
    Effect.gen(function* () {
      const mac = { click: true, keyring: "", keychain: makeKeychain() };
      mac.keychain.state.isThePerson = false;
      const approval = yield* start(folder, mac, "super-agent");
      expect(yield* approval.ask).toBe(false);
      expect(yield* approval.read).toBe(false);
      expect(mac.keychain.asked).toEqual(["turn it on"]);
      expect(yield* (yield* start(folder, mac)).ask).toBe(true);
      mac.keychain.state.isThePerson = true;
      mac.keychain.state.locked = true;
      expect(yield* approval.ask).toBe(true);
      expect(yield* approval.untilQuit).toBe(true);
      expect(yield* (yield* start(folder, mac, "super-agent")).read).toBe(false);
    }),
  ),
);

it.effect("ends Super agent mode with Fox where the system cannot check who is there", () =>
  inFolder((folder) =>
    Effect.gen(function* () {
      const linux = { click: true, keyring: "kwallet6" };
      const approval = yield* start(folder, linux, "super-agent");
      expect(yield* approval.untilQuit).toBe(true);
      expect(yield* approval.ask).toBe(true);
      expect(yield* approval.read).toBe(true);
      expect(yield* (yield* start(folder, linux, "super-agent")).read).toBe(false);
      expect(yield* (yield* start(folder, linux)).untilQuit).toBe(false);
      const plain = { click: true, keyring: "basic_text" };
      expect(yield* (yield* start(folder, plain)).untilQuit).toBe(true);
    }),
  ),
);

it.effect("a turn off takes back a question that is still open", () =>
  inFolder((folder) =>
    Effect.gen(function* () {
      for (const during of ["question", "touch id", "save"] as const) {
        const keychain = makeKeychain();
        const yes = { click: true, keyring: "kwallet6", keychain };
        const open = yield* Deferred.make<void>();
        const answer = yield* Deferred.make<void>();
        const wait = (at: typeof during) =>
          at === during
            ? Deferred.succeed(open, undefined).pipe(Effect.andThen(Deferred.await(answer)))
            : Effect.void;
        const approval = yield* ComputerApproval.make(
          "super-agent",
          () => Effect.as(wait("question"), true),
          Effect.void,
          {
            secrets: {
              ...keychain.secrets,
              renew: (name, reason) =>
                Effect.andThen(wait("touch id"), keychain.secrets.renew(name, reason)),
            },
            reason: Effect.succeed("turn it on"),
          },
        ).pipe(
          Effect.provide(
            Layer.effect(
              FileSystem.FileSystem,
              Effect.map(FileSystem.FileSystem, (files) => ({
                ...files,
                writeFile: (...file: Parameters<typeof files.writeFile>) =>
                  Effect.andThen(wait("save"), files.writeFile(...file)),
              })),
            ).pipe(Layer.provideMerge(layer(folder, yes))),
          ),
        );
        const asking = yield* Effect.forkChild(approval.ask, { startImmediately: true });
        yield* Deferred.await(open);
        const forgetting = yield* Effect.forkChild(approval.forget, { startImmediately: true });
        yield* Deferred.succeed(answer, undefined);
        expect(yield* Fiber.join(asking)).toBe(false);
        yield* Fiber.join(forgetting);
        expect(yield* approval.read).toBe(false);
        expect(keychain.items.size).toBe(0);
        expect(yield* (yield* start(folder, yes, "super-agent")).read).toBe(false);
      }
    }),
  ),
);
