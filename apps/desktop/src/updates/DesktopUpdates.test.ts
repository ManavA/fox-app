// oxlint-disable-next-line effecttsgo/node-builtin-import -- Removes the temporary home that the real settings file uses.
import * as NodeFSP from "node:fs/promises";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Generates an Ed25519 fixture key.
import * as NodeCrypto from "node:crypto";

import { assert, describe, expect, it } from "@effect/vitest";
import { DESKTOP_UPDATE_RESTART_MARKER_FILE } from "@t3tools/contracts/desktopBootstrap";
import { DesktopUpdateStateSchema } from "@t3tools/contracts/ipc";
import { FOX_UPDATES_OFF } from "@t3tools/shared/foxReleases";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ElectronUpdater from "../electron/ElectronUpdater.ts";
import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as DesktopUpdatePolicy from "./DesktopUpdatePolicy.ts";
import * as DesktopUpdates from "./DesktopUpdates.ts";
import { signReleasePolicy } from "./releasePolicy.ts";
import { flushCallbacks, makeHarness, type UpdatesHarnessOptions } from "./updatesTestHarness.ts";

const encodeUpdateState = Schema.encodeEffect(DesktopUpdateStateSchema);

// Subscribes before emitting, so the state the emit publishes is the one awaited, not a scheduler yield.
const nextPublishedState = (emit: () => void) =>
  Effect.gen(function* () {
    const updates = yield* DesktopUpdates.DesktopUpdates;
    const { changes } = yield* updates.subscribe;
    const published = yield* Stream.runHead(changes).pipe(Effect.forkChild);
    emit();
    yield* Fiber.join(published);
    return yield* updates.getState;
  });

describe("DesktopUpdates", () => {
  it.effect.each([
    ["an AppImage", { env: { APPIMAGE: "/home/me/Fox.AppImage" } }, "manual"],
    ["an extracted AppImage", { extractedAppImage: true }, "manual"],
    [
      "a .deb",
      {
        packageType: "deb\n",
        dpkgFileList: "/usr/share/doc/t3code\n/opt/T3 Code/t3code\n",
      },
      "manual",
    ],
    ["a .deb that dpkg finds", { packageType: "deb\n", dpkgSearchFinds: true }, "manual"],
    [
      "a repackaged .deb",
      { packageType: "deb\n", dpkgFileList: "/opt/T3 Code (Nightly)/t3code\n" },
      "disabled",
    ],
    ["a distribution's copy", { dpkgSearchFinds: true }, "disabled"],
    [
      "an AppImage with an administrator's feed",
      {
        env: { APPIMAGE: "/home/me/Fox.AppImage" },
        policy: {
          ...DesktopUpdatePolicy.unmanagedUpdatePolicy,
          message: "Managed.",
          feedUrl: "https://updates.example.com/fox",
        },
      },
      "disabled",
    ],
  ] as const satisfies ReadonlyArray<readonly [string, UpdatesHarnessOptions, string]>)(
    "never downloads or installs on Linux: %s",
    ([_name, options, status]) => {
      const harness = makeHarness({
        platform: "linux",
        ...options,
        checkForUpdates: Effect.sync(() => harness.emit("update-available", { version: "1.2.4" })),
      });
      return Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          const desktopState = yield* DesktopState.DesktopState;
          yield* updates.configure;
          yield* TestClock.adjust("2 hours");
          assert.equal((yield* updates.getState).status, status);
          assert.isFalse(yield* Ref.get(desktopState.canInstallUpdates));
          assert.isFalse((yield* updates.download).accepted);
          assert.isFalse((yield* updates.install).accepted);
          assert.isFalse((yield* updates.installPrepared("1.2.4", { now: true })).accepted);
          assert.equal(harness.downloadCount(), 0);
          assert.equal(harness.quitAndInstalls(), 0);
        }),
      ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
    },
  );

  it.effect("ignores the mock update settings unless the build was made for them", () =>
    Effect.gen(function* () {
      const env = {
        T3CODE_DESKTOP_MOCK_UPDATES: "true",
        T3CODE_DESKTOP_MOCK_UPDATE_SERVER_PORT: "4141",
      };
      for (const appUpdateYml of [undefined, "provider: generic\nurl: http://localhost:3000\n"]) {
        const harness = makeHarness({ env, ...(appUpdateYml && { appUpdateYml }) });
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* (yield* DesktopUpdates.DesktopUpdates).configure;
            assert.notInclude(JSON.stringify(harness.feedUrls()), "localhost");
          }),
        ).pipe(Effect.provide(harness.layer));
      }
    }),
  );

  it.effect.each([
    ["a disk image", "/Volumes/Fox/Fox.app", ["/Volumes/Fox/Fox.app", "/Volumes/Fox"]],
    ["a translocated copy", "/private/var/folders/x/AppTranslocation/A/d/Fox.app", []],
    ["a read-only folder", "/Users/me/tools/Fox.app", ["/Users/me/tools"]],
    ["Applications", "/Applications/Fox.app", ["/Applications", "/Applications/Fox.app"]],
    ["a folder of one's own", "/Users/me/tools/Fox.app", []],
  ] as const)(
    "stops nothing when Fox cannot replace itself: %s",
    ([name, bundle, readOnlyPaths]) => {
      const blocked = !name.startsWith("Applications") && !name.startsWith("a folder");
      const harness = makeHarness({
        executablePath: `${bundle}/Contents/MacOS/Fox`,
        readOnlyPaths,
      });
      return Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;
          yield* nextPublishedState(() =>
            harness.emit("update-downloaded", {
              version: "1.2.4",
              downloadedFile: "/cache/update",
            }),
          );
          const result = yield* updates.install;
          if (blocked) {
            assert.equal(result.state.message, "Move Fox to Applications to update.");
            assert.equal(result.state.errorContext, "install");
            assert.deepEqual(harness.installSteps, []);
          } else {
            assert.equal(harness.quitAndInstalls(), 1);
          }
        }),
      ).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect("downloads again when the archive changed after the download", () => {
    const update = {
      version: "1.2.4",
      downloadedFile: "/cache/update",
      files: [{ url: "Fox-1.2.4-arm64.zip", sha512: "bm90IHRoaXM=" }],
    };
    const harness = makeHarness({
      archive: { contents: "swapped", appVersion: "1.2.4" },
      checkForUpdates: Effect.sync(() => harness.emit("update-available", update)),
      downloadUpdate: Effect.sync(() => harness.emit("update-downloaded", update)),
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* nextPublishedState(() => harness.emit("update-downloaded", update));
        const result = yield* updates.install;
        assert.isTrue(harness.deletedFiles.has("/cache/update"));
        assert.equal(harness.downloadCount(), 1);
        // The second archive is wrong as well, so Fox keeps running.
        assert.equal(result.state.errorContext, "download");
        assert.deepEqual(harness.installSteps, []);
      }),
    ).pipe(Effect.provide(harness.layer));
  });

  it.effect("refuses an archive that holds another version than the feed says", () => {
    const harness = makeHarness({ archive: { contents: "", appVersion: "1.2.2" } });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* nextPublishedState(() =>
          harness.emit("update-downloaded", { version: "1.2.4", downloadedFile: "/cache/update" }),
        );
        const result = yield* updates.install;
        assert.equal(result.state.status, "available");
        assert.include(result.state.message ?? "", "1.2.2");
        assert.deepEqual(harness.installSteps, []);
      }),
    ).pipe(Effect.provide(harness.layer));
  });

  it.effect("follows the saved track on Linux and only names the new version", () => {
    const harness = makeHarness({
      platform: "linux",
      extractedAppImage: true,
      beforeSetUpdateChannel: Effect.void,
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        const desktop = yield* DesktopState.DesktopState;
        assert.isFalse(yield* Ref.get(desktop.canInstallUpdates));
        assert.isTrue((yield* updates.check("menu")).checked);
        const offer = yield* nextPublishedState(() =>
          harness.emit("update-available", { version: "1.2.4" }),
        );
        assert.equal(offer.status, "manual");
        assert.equal(offer.availableVersion, "1.2.4");
        assert.isFalse(offer.enabled);
        assert.isFalse((yield* updates.download).accepted);
        assert.isFalse((yield* updates.install).accepted);
        assert.equal(harness.downloadCount(), 0);
        assert.equal(harness.quitAndInstalls(), 0);
        const withdrawn = yield* nextPublishedState(() => harness.emit("update-not-available", {}));
        assert.equal(withdrawn.status, "up-to-date");
        assert.isNull(withdrawn.availableVersion);

        // A manual install only saves the track. There is no guarded reinstall or release floor.
        yield* updates.setChannel("nightly");
        const nightly = yield* nextPublishedState(() =>
          harness.emit("update-available", { version: "1.2.4-nightly.20261213.1" }),
        );
        assert.equal(nightly.status, "manual");
        assert.equal(nightly.channel, "nightly");
        assert.isFalse(harness.checkAllowedDowngrade.at(-1));
        const none = yield* nextPublishedState(() => harness.emit("update-not-available", {}));
        assert.equal(none.status, "up-to-date");
      }),
    ).pipe(Effect.provide(harness.layer));
  });

  it.effect("re-checks an offered update without announcing it again", () => {
    const harness = makeHarness();

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        harness.emit("update-available", {
          version: "1.2.4",
          releaseNotes: "## What's changed\n- fix: queued update",
        });
        yield* flushCallbacks;
        const offeredStates = harness.sentStates.length;

        yield* updates.check("poll");
        harness.emit("update-available", { version: "1.2.4" });
        yield* flushCallbacks;
        assert.equal(harness.sentStates.length, offeredStates);

        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;
        const downloadedStates = harness.sentStates.length;

        const result = yield* updates.check("poll");
        assert.isTrue(result.checked);

        harness.emit("update-available", { version: "1.2.4" });
        yield* flushCallbacks;
        assert.equal(harness.sentStates.length, downloadedStates);

        const unchangedState = yield* updates.getState;
        assert.equal(unchangedState.status, "downloaded");
        assert.equal(unchangedState.downloadedVersion, "1.2.4");
        assert.deepEqual(unchangedState.releaseNotes, [
          { version: "1.2.4", items: ["fix: queued update"], totalItems: 1 },
        ]);
        assert.equal(unchangedState.omittedReleaseCount, 0);

        const nextResult = yield* updates.check("poll");
        assert.isTrue(nextResult.checked);

        harness.emit("update-available", { version: "1.2.5" });
        yield* flushCallbacks;

        const state = yield* updates.getState;
        assert.equal(state.status, "available");
        assert.equal(state.availableVersion, "1.2.5");
        assert.isNull(state.downloadedVersion);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("installs a downloaded offer on confirmed quit", () => {
    const harness = makeHarness();
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        harness.emit("update-available", { version: "1.2.4" });
        yield* flushCallbacks;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;
        const step = (name: string) => Effect.sync(() => void harness.installSteps.push(name));
        assert.isTrue(
          yield* updates.installOnQuit({ beforeStop: step("before"), afterStop: step("after") }),
        );
        assert.equal(harness.quitAndInstalls(), 1);
        assert.isTrue(
          harness.installSteps.indexOf("before") < harness.installSteps.indexOf("closeSshTunnels"),
        );
        // The choice at quit is carried out, then the installer ends the app.
        assert.deepEqual(harness.installSteps.slice(-2), ["after", "quitAndInstall"]);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("does not retry a failed automatic install while idle", () => {
    const harness = makeHarness({
      systemIdleSeconds: 600,
      prepareInstall: Effect.fail(
        new ElectronUpdater.ElectronUpdaterQuitAndInstallError({
          channel: "latest",
          isSilent: true,
          isForceRunAfter: true,
          cause: new Error("Update cannot start"),
        }),
      ),
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        harness.emit("update-available", { version: "1.2.4" });
        yield* flushCallbacks;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;
        assert.isFalse(
          yield* updates.installOnQuit({ beforeStop: Effect.void, afterStop: Effect.void }),
        );
        assert.equal((yield* updates.getState).errorContext, "install");
        const steps = [...harness.installSteps];
        yield* TestClock.adjust("10 seconds");
        assert.isFalse(
          yield* updates.installOnQuit({ beforeStop: Effect.void, afterStop: Effect.void }),
        );
        assert.deepEqual(harness.installSteps, steps);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect.each(["chat", "terminal"] as const)(
    "keeps a downloaded update waiting while a %s is running",
    (kind) =>
      Effect.gen(function* () {
        const installed = yield* Deferred.make<void>();
        let busy = true;
        const harness = makeHarness({
          systemIdleSeconds: 600,
          quitAndInstall: Deferred.succeed(installed, undefined).pipe(Effect.asVoid),
          whileIdle: (operation) =>
            Effect.gen(function* () {
              if (busy) return { outcome: "busy", blockers: [{ kind, title: "Work" }] } as const;
              yield* operation;
              return { outcome: "switched" } as const;
            }),
        });
        yield* Effect.scoped(
          Effect.gen(function* () {
            const updates = yield* DesktopUpdates.DesktopUpdates;
            yield* updates.configure;
            harness.emit("update-available", { version: "1.2.4" });
            yield* flushCallbacks;
            harness.emit("update-downloaded", { version: "1.2.4" });
            yield* flushCallbacks;
            yield* TestClock.adjust("11 minutes");
            assert.equal(harness.quitAndInstalls(), 0);
            busy = false;
            yield* TestClock.adjust("5 seconds");
            assert.equal(harness.quitAndInstalls(), 0);
            yield* TestClock.adjust("5 minutes");
            yield* Deferred.await(installed);
            assert.equal(harness.quitAndInstalls(), 1);
          }),
        ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
      }),
  );

  it.effect("holds a build that did not complete either startup", () => {
    const harness = makeHarness({
      installRecord: JSON.stringify({
        fromVersion: "1.2.3",
        targetVersion: "1.2.4",
        startupAttempts: 2,
      }),
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        harness.emit("update-available", { version: "1.2.4" });
        yield* flushCallbacks;
        const state = yield* updates.getState;
        assert.equal(state.rejectedVersion, "1.2.4");
        assert.isNull(state.availableVersion);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect.each(["withdrawn", "wrong signature"] as const)(
    "cancels a pending restart when the feed returns %s",
    (mode) => {
      const { publicKey, privateKey } = NodeCrypto.generateKeyPairSync("ed25519");
      const pin = publicKey.export({ type: "spki", format: "der" }).toString("base64");
      const key = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
      const harness = makeHarness({
        appUpdateYml: `provider: generic\nurl: https://updates.example.invalid\nreleasePolicyPublicKey: ${pin}\n`,
        systemIdleSeconds: 600,
      });
      const info = {
        version: "1.2.4",
        files: [{ url: "Fox.zip", sha512: Buffer.alloc(64).toString("base64"), size: 2000 }],
      };
      const offered = { ...info, policySignature: signReleasePolicy(info, key) };
      const withdrawn = { ...info, withdrawn: true };
      const revised =
        mode === "withdrawn"
          ? { ...withdrawn, policySignature: signReleasePolicy(withdrawn, key) }
          : { ...offered, withdrawn: true };
      return Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;
          harness.emit("update-available", offered);
          yield* flushCallbacks;
          harness.emit("update-downloaded", offered);
          yield* flushCallbacks;
          assert.equal((yield* updates.getState).downloadedVersion, "1.2.4");
          harness.emit("update-available", revised);
          yield* flushCallbacks;
          assert.isNull((yield* updates.getState).downloadedVersion);
          yield* TestClock.adjust("5 seconds");
          assert.equal(harness.quitAndInstalls(), 0);
        }),
      ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
    },
  );

  it.effect("preserves a queued installer when the feed has no update", () => {
    const harness = makeHarness();

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        harness.emit("update-available", {
          version: "1.2.4",
          releaseNotes: "## What's changed\n- fix: queued update",
        });
        yield* flushCallbacks;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;

        yield* updates.check("poll");
        harness.emit("update-not-available");
        yield* flushCallbacks;

        const state = yield* updates.getState;
        assert.equal(state.status, "downloaded");
        assert.equal(state.availableVersion, "1.2.4");
        assert.equal(state.downloadedVersion, "1.2.4");
        assert.deepEqual(state.releaseNotes, [
          { version: "1.2.4", items: ["fix: queued update"], totalItems: 1 },
        ]);
        assert.equal(state.omittedReleaseCount, 0);
        assert.equal(state.downloadPercent, 100);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("downloads on startup and refreshes in the background without installing", () => {
    let version = "1.2.4";
    const harness = makeHarness({
      checkForUpdates: Effect.sync(() => harness.emit("update-available", { version })),
      downloadUpdate: Effect.sync(() => harness.emit("update-downloaded", { version })),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        yield* TestClock.adjust("15 seconds");
        assert.equal(harness.checkCount(), 1);
        assert.equal((yield* updates.getState).downloadedVersion, "1.2.4");

        yield* TestClock.adjust("59 minutes");
        assert.equal(harness.checkCount(), 1);

        yield* TestClock.adjust("1 minute");
        assert.equal(harness.checkCount(), 2);
        assert.equal(harness.downloadCount(), 1);

        version = "1.2.5";
        harness.emit("resume");
        yield* TestClock.adjust("15 seconds");
        assert.equal(harness.checkCount(), 3);
        assert.equal(harness.downloadCount(), 2);
        assert.equal((yield* updates.getState).downloadedVersion, version);
        assert.deepEqual(harness.installSteps, []);

        version = "1.2.6";
        assert.isTrue((yield* updates.install).accepted);
        assert.equal(harness.checkCount(), 3);
        assert.equal(harness.downloadCount(), 2);
        assert.equal(harness.quitAndInstalls(), 1);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("offers but does not download in the background on a metered network", () => {
    const harness = makeHarness({
      metered: true,
      checkForUpdates: Effect.sync(() => harness.emit("update-available", { version: "1.2.4" })),
      downloadUpdate: Effect.sync(() => harness.emit("update-downloaded", { version: "1.2.4" })),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        yield* TestClock.adjust("15 seconds");
        harness.emit("resume");
        yield* TestClock.adjust("1 hour");
        assert.equal(harness.checkCount(), 3);
        assert.equal(harness.downloadCount(), 0);
        assert.equal((yield* updates.getState).availableVersion, "1.2.4");

        assert.isTrue((yield* updates.download).completed);
        assert.equal(harness.downloadCount(), 1);
        assert.equal((yield* updates.getState).downloadedVersion, "1.2.4");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect(
    "tries a failed download again after longer and longer waits, and every hour after the day",
    () => {
      let version = "1.2.4";
      const harness = makeHarness({
        platform: "win32",
        checkForUpdates: Effect.sync(() => harness.emit("update-available", { version })),
        downloadUpdate: Effect.fail(
          new ElectronUpdater.ElectronUpdaterDownloadUpdateError({
            channel: "latest",
            cause: new Error("Invalid signature"),
          }),
        ),
      });
      const wake = (offer: string) =>
        Effect.gen(function* () {
          version = offer;
          harness.emit("resume");
          yield* TestClock.adjust("15 seconds");
        });
      const startup = Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* TestClock.adjust("15 seconds");
        assert.equal((yield* updates.getState).status, "available");
        return updates;
      });
      return Effect.gen(function* () {
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* startup;
            yield* wake("1.2.4");
            yield* wake("1.2.5");
            yield* wake("1.2.4");
            assert.equal(harness.checkCount(), 4);
            assert.equal(harness.downloadCount(), 2);
          }),
        ).pipe(Effect.provide(harness.layer));

        // Rebuild the service with the same files, as on a relaunch.
        yield* Effect.scoped(
          Effect.gen(function* () {
            const updates = yield* startup;
            assert.equal(harness.downloadCount(), 2);
            const waited: Array<number> = [];
            let hours = 0;
            while (harness.downloadCount() < 7) {
              const before = harness.downloadCount();
              yield* TestClock.adjust("1 hour");
              hours += 1;
              if (harness.downloadCount() === before) continue;
              waited.push(hours);
              hours = 0;
            }
            assert.deepEqual(waited, [1, 4, 16, 3, 1]);
            assert.isTrue((yield* updates.getState).canRetry);
            assert.isFalse((yield* updates.download).completed);
            assert.equal(harness.downloadCount(), 8);
            yield* wake("1.2.6");
            assert.equal(harness.downloadCount(), 9);
          }),
        ).pipe(Effect.provide(harness.layer));
      }).pipe(Effect.provide(TestClock.layer()));
    },
  );

  it.effect("retries an interrupted transfer after an hour without installing", () => {
    const version = "1.2.4";
    const harness = makeHarness({
      platform: "win32",
      checkForUpdates: Effect.sync(() => harness.emit("update-available", { version })),
      downloadUpdate: Effect.suspend(() =>
        harness.downloadCount() === 1
          ? Effect.never
          : Effect.sync(() => harness.emit("update-downloaded", { version })),
      ),
    });
    const startup = Effect.gen(function* () {
      const updates = yield* DesktopUpdates.DesktopUpdates;
      yield* updates.configure;
      yield* TestClock.adjust("15 seconds");
      return updates;
    });
    return Effect.gen(function* () {
      yield* Effect.scoped(startup).pipe(Effect.provide(harness.layer));
      assert.equal(harness.downloadCount(), 1);
      yield* Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* startup;
          assert.equal(harness.downloadCount(), 1);
          yield* TestClock.adjust("1 hour");
          assert.equal(harness.downloadCount(), 2);
          assert.equal((yield* updates.getState).downloadedVersion, version);
          assert.equal(harness.quitAndInstalls(), 0);
        }),
      ).pipe(Effect.provide(harness.layer));
    }).pipe(Effect.provide(TestClock.layer()));
  });

  it.effect("keeps an offered update and retries once when a poll fails", () => {
    let online = true;
    const harness = makeHarness({
      checkForUpdates: Effect.suspend(() =>
        online
          ? Effect.void
          : Effect.fail(
              new ElectronUpdater.ElectronUpdaterCheckForUpdatesError({
                channel: null,
                cause: new Error("net::ERR_INTERNET_DISCONNECTED"),
              }),
            ),
      ),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        harness.emit("update-available", {
          version: "1.2.4",
          releaseNotes: "## What's changed\n- fix: queued update",
        });
        yield* flushCallbacks;

        online = false;
        yield* TestClock.adjust("15 seconds");
        assert.equal(harness.checkCount(), 1);
        const state = yield* updates.getState;
        assert.equal(state.status, "available");
        assert.equal(state.availableVersion, "1.2.4");
        assert.isNull(state.message);
        assert.lengthOf(state.releaseNotes, 1);

        online = true;
        yield* TestClock.adjust("2 minutes");
        assert.equal(harness.checkCount(), 2);
        assert.equal(harness.downloadCount(), 1);
        yield* TestClock.adjust("2 minutes");
        assert.equal(harness.checkCount(), 2);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect.each([
    { action: "download", offer: "update-available", found: "1.2.5", accepted: true },
    { action: "install", offer: "update-downloaded", found: "1.2.5", accepted: false },
  ] as const)(
    "a $action waiting out a refresh check acts on what it found ($found)",
    ({ action, offer, found, accepted }) =>
      Effect.gen(function* () {
        const checkStarted = yield* Deferred.make<void>();
        const releaseCheck = yield* Deferred.make<void>();
        const harness = makeHarness({
          checkForUpdates: Deferred.succeed(checkStarted, undefined).pipe(
            Effect.andThen(Deferred.await(releaseCheck)),
            // electron-updater emits the check's outcome before its promise resolves.
            Effect.andThen(
              Effect.sync(() => {
                if (found !== null) harness.emit("update-available", { version: found });
              }),
            ),
          ),
        });

        yield* Effect.scoped(
          Effect.gen(function* () {
            const updates = yield* DesktopUpdates.DesktopUpdates;
            yield* updates.configure;
            harness.emit(offer, { version: "1.2.4" });
            yield* flushCallbacks;

            const checkFiber = yield* updates.check("poll").pipe(Effect.forkScoped);
            yield* Deferred.await(checkStarted);
            const actionFiber = yield* updates[action].pipe(Effect.forkScoped);
            yield* flushCallbacks;

            yield* Deferred.succeed(releaseCheck, undefined);
            assert.isTrue((yield* Fiber.join(checkFiber)).checked);
            assert.equal((yield* Fiber.join(actionFiber)).accepted, accepted);
            const state = yield* updates.getState;
            assert.equal(state.availableVersion, found ?? "1.2.4");
            if (action === "download") assert.equal(state.status, "downloading");
          }),
        ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
      }),
  );

  it.effect("preserves a queued installer after a background updater error", () => {
    const harness = makeHarness({
      checkForUpdates: Effect.sync(() => harness.emit("update-not-available")),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;

        harness.emit("error", new Error("background updater failure"));
        yield* flushCallbacks;

        const state = yield* updates.getState;
        assert.equal(state.status, "error");
        assert.equal(state.downloadedVersion, "1.2.4");
        assert.isNull(state.errorContext);

        const result = yield* updates.install;
        assert.isTrue(result.accepted);
        assert.isNull(result.state.message);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  const beta = "2.0.0-beta.4";
  const updaterCheckFailure = (message: string, code?: string) =>
    Effect.fail(
      new ElectronUpdater.ElectronUpdaterCheckForUpdatesError({
        channel: "beta",
        cause: Object.assign(new Error(message), code === undefined ? {} : { code }),
      }),
    );

  it.effect("keeps a beta user on betas, also once a stable version is installed", () => {
    const home = `/tmp/t3-desktop-updates-beta-${process.pid}`;
    const feeds = (appVersion: string) => {
      const harness = makeHarness({ appVersion, env: { T3CODE_HOME: home } });
      return Effect.scoped(
        Effect.gen(function* () {
          yield* (yield* DesktopAppSettings.DesktopAppSettings).load;
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;
          return { feed: harness.feed(), beta: (yield* updates.getState).beta };
        }),
      ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
    };
    return Effect.gen(function* () {
      const stable = { feed: { channel: "latest", allowPrerelease: false }, beta: false };
      const betas = { feed: { channel: "beta", allowPrerelease: true }, beta: true };
      assert.deepEqual(yield* feeds("2.0.0"), stable);
      assert.deepEqual(yield* feeds(beta), betas);
      assert.deepEqual(yield* feeds("2.0.0"), betas);
    }).pipe(
      Effect.ensuring(Effect.promise(() => NodeFSP.rm(home, { recursive: true, force: true }))),
    );
  });

  it.effect("stops following betas and drops the offered one when a person turns them off", () => {
    const harness = makeHarness({ appVersion: beta });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        harness.emit("update-downloaded", { version: "2.0.0-beta.5" });
        const state = yield* updates.setPreferences({ beta: false });
        assert.isFalse(state.beta);
        assert.isNull(state.downloadedVersion);
        assert.deepEqual(harness.feed(), { channel: "latest", allowPrerelease: false });
        harness.emit("update-available", { version: "2.0.0-beta.5" });
        assert.isNull((yield* updates.getState).availableVersion);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("keeps checking when an older renderer tries to disable automatic updates", () => {
    const harness = makeHarness({ appVersion: beta });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        assert.isTrue((yield* updates.setPreferences({ automatic: false })).automatic);
        yield* TestClock.adjust("16 seconds");
        assert.equal(harness.checkCount(), 1);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("checks again when the network comes back", () => {
    let online = false;
    const harness = makeHarness({ online: Effect.sync(() => online) });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* TestClock.adjust("16 seconds");
        assert.equal(harness.checkCount(), 1);
        online = true;
        yield* TestClock.adjust("4 seconds");
        assert.equal(harness.checkCount(), 2);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("says nothing about a background check without a network", () => {
    const harness = makeHarness({
      checkForUpdates: updaterCheckFailure("net::ERR_INTERNET_DISCONNECTED"),
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* TestClock.adjust("1 hour");
        assert.isAbove(harness.checkCount(), 1);
        const silent = yield* updates.getState;
        assert.equal(silent.status, "idle");
        assert.isNull(silent.message);

        assert.equal((yield* updates.check("web-ui")).state.status, "error");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect.each([
    ["has no file for this system", "404", "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND"],
    ["does not exist yet", 'HttpError: 406 "GET"', "ERR_UPDATER_LATEST_VERSION_NOT_FOUND"],
  ] as const)("is up to date when the newest release %s", ([, message, code]) => {
    const harness = makeHarness({ checkForUpdates: updaterCheckFailure(message, code) });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        assert.equal((yield* updates.check("web-ui")).state.status, "up-to-date");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("logs the redacted cause of a rejected update check", () => {
    const cause = Object.assign(
      new Error("request failed for https://user:secret@example.com/update?token=secret"),
      { code: "ERR_UPDATER_LATEST_VERSION_NOT_FOUND" },
    );
    const updaterError = new ElectronUpdater.ElectronUpdaterCheckForUpdatesError({
      channel: null,
      cause,
    });
    const harness = makeHarness({ checkForUpdates: Effect.fail(updaterError) });
    const loggedAnnotations: Array<Record<string, unknown>> = [];
    const logger = Logger.make(({ fiber }) => {
      const annotations = fiber.getRef(References.CurrentLogAnnotations);
      if (annotations.errorTag === "ElectronUpdaterCheckForUpdatesError") {
        loggedAnnotations.push(annotations);
      }
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        yield* updates.check("manual");

        const state = yield* updates.getState;
        const loggedAnnotation = loggedAnnotations.at(-1);
        assert.isDefined(loggedAnnotation);
        assert.equal(loggedAnnotation.errorTag, "ElectronUpdaterCheckForUpdatesError");
        assert.isNull(loggedAnnotation.channel);
        assert.equal(
          loggedAnnotation.cause,
          "Error [ERR_UPDATER_LATEST_VERSION_NOT_FOUND]: request failed for [redacted URL]",
        );
        assert.notProperty(loggedAnnotation, "error");
        assert.notInclude(Object.values(loggedAnnotation).map(String).join(" "), "secret");
        assert.equal(
          state.message,
          "Electron updater failed to check for updates on channel default.",
        );
        assert.notInclude(state.message ?? "", "secret");
      }),
    ).pipe(
      Effect.provide(
        Layer.mergeAll(
          TestClock.layer(),
          harness.layer,
          Logger.layer([logger], { mergeWithExisting: false }),
        ),
      ),
    );
  });

  it.effect("downloads the newest release published since the last check", () => {
    // electron-updater downloads the release its last checkForUpdates found.
    let published = "1.2.4";
    let lastChecked: string | undefined;
    const harness = makeHarness({
      checkForUpdates: Effect.sync(() => {
        lastChecked = published;
        harness.emit("update-available", { version: published });
      }),
      downloadUpdate: Effect.sync(() => {
        harness.emit("update-downloaded", { version: lastChecked });
      }),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* updates.check("poll");
        yield* flushCallbacks;
        assert.equal((yield* updates.getState).availableVersion, "1.2.4");

        published = "1.2.5";
        const result = yield* updates.download;
        yield* flushCallbacks;
        assert.isTrue(result.completed);
        assert.equal((yield* updates.getState).downloadedVersion, "1.2.5");
        const checks = harness.checkCount();
        yield* TestClock.adjust("5 seconds");
        assert.isTrue((yield* updates.install).accepted);
        assert.equal(harness.checkCount(), checks);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("keeps its own server running until its work ends, then installs once", () => {
    const blockers = [{ kind: "terminal" as const, title: "pnpm dev" }];
    const installed = Deferred.makeUnsafe<void>();
    let busy = true;
    const harness = makeHarness({
      quitAndInstall: Deferred.succeed(installed, undefined).pipe(Effect.asVoid),
      whileIdle: (operation) =>
        Effect.gen(function* () {
          if (busy) return { outcome: "busy" as const, blockers };
          yield* operation;
          return { outcome: "switched" as const };
        }),
      checkForUpdates: Effect.sync(() => harness.emit("update-available", { version: "1.2.5" })),
      downloadUpdate: Effect.sync(() => harness.emit("update-downloaded", { version: "1.2.5" })),
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* updates.check("poll");
        yield* updates.download;
        const result = yield* updates.installPrepared("1.2.5");
        assert.isTrue(result.accepted);
        // The wait first reads its record from the real disk, outside the test clock.
        yield* Effect.promise(() =>
          expect.poll(() => harness.sentStates.at(-1)?.waiting?.blockers).toEqual(blockers),
        );
        yield* TestClock.adjust("10 minutes");
        assert.deepEqual((yield* updates.getState).waiting?.blockers, blockers);
        assert.equal(harness.quitAndInstalls(), 0);
        assert.notInclude(harness.installSteps, "closeSshTunnels");
        busy = false;
        yield* TestClock.adjust("30 seconds");
        yield* Deferred.await(installed);
        assert.equal(harness.quitAndInstalls(), 1);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("installs the retained download when a stale feed offers an older release", () => {
    let published: string | null = "1.2.5";
    let installedVersion: string | null | undefined;
    const harness = makeHarness({
      checkForUpdates: Effect.sync(() => harness.emit("update-available", { version: published })),
      downloadUpdate: Effect.sync(() => harness.emit("update-downloaded", { version: "1.2.5" })),
      quitAndInstall: Effect.sync(() => {
        installedVersion = harness.sentStates.at(-1)?.downloadedVersion;
      }),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* updates.check("poll");
        yield* updates.download;
        yield* flushCallbacks;

        published = "1.2.4";
        yield* TestClock.adjust("2 minutes");
        const checks = harness.checkCount();
        const result = yield* updates.installPrepared("1.2.5");
        assert.isTrue(result.accepted);
        assert.equal(harness.downloadCount(), 1);
        assert.equal(harness.checkCount(), checks);
        assert.equal(installedVersion, "1.2.5");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("requires fresh confirmation when cache recovery downloads another release", () => {
    const harness = makeHarness({
      checkForUpdates: Effect.sync(() => harness.emit("update-available", { version: "1.2.5" })),
      downloadUpdate: Effect.sync(() => harness.emit("update-downloaded", { version: "1.2.5" })),
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* nextPublishedState(() =>
          harness.emit("update-downloaded", { version: "1.2.4", downloadedFile: "/cache/update" }),
        );
        harness.deletedFiles.add("/cache/update");
        const result = yield* updates.installPrepared("1.2.4");
        assert.equal(result.state.downloadedVersion, "1.2.5");
        assert.isFalse(result.accepted);
        assert.equal(harness.quitAndInstalls(), 0);
        assert.isTrue((yield* updates.installPrepared("1.2.5")).accepted);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("an install whose archive is gone waits out a running check and downloads again", () =>
    Effect.gen(function* () {
      const checkStarted = yield* Deferred.make<void>();
      const releaseCheck = yield* Deferred.make<void>();
      const harness = makeHarness({
        checkForUpdates: Deferred.succeed(checkStarted, undefined).pipe(
          Effect.andThen(Deferred.await(releaseCheck)),
          Effect.andThen(Effect.sync(() => harness.emit("update-available", { version: "1.2.4" }))),
        ),
        downloadUpdate: Effect.sync(() => harness.emit("update-downloaded", { version: "1.2.4" })),
      });

      yield* Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;
          yield* nextPublishedState(() =>
            harness.emit("update-downloaded", {
              version: "1.2.4",
              downloadedFile: "/cache/update",
            }),
          );
          harness.deletedFiles.add("/cache/update");

          const check = yield* updates.check("poll").pipe(Effect.forkScoped);
          yield* Deferred.await(checkStarted);
          const install = yield* updates.install.pipe(Effect.forkScoped);
          yield* flushCallbacks;
          yield* Deferred.succeed(releaseCheck, undefined);
          yield* Fiber.join(check);

          assert.isTrue((yield* Fiber.join(install)).accepted);
          assert.equal(harness.downloadCount(), 1);
          assert.equal(harness.quitAndInstalls(), 1);
        }),
      ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
    }),
  );

  it.effect("restores download state and permits retry after interruption", () =>
    Effect.gen(function* () {
      const actionStarted = yield* Deferred.make<void>();
      let disableDifferentialCalls = 0;
      const harness = makeHarness({
        setDisableDifferentialDownload: Effect.suspend(() => {
          disableDifferentialCalls += 1;
          if (disableDifferentialCalls === 1) {
            return Effect.void;
          }
          if (disableDifferentialCalls === 2) {
            return Deferred.succeed(actionStarted, undefined).pipe(Effect.andThen(Effect.never));
          }
          return Effect.void;
        }),
      });

      yield* Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;
          harness.emit("update-available", { version: "1.2.4" });
          yield* flushCallbacks;

          const downloadFiber = yield* updates.download.pipe(Effect.forkScoped);
          yield* Deferred.await(actionStarted);
          yield* Fiber.interrupt(downloadFiber);

          const interruptedState = yield* updates.getState;
          assert.equal(interruptedState.status, "available");
          assert.isNull(interruptedState.message);

          const retry = yield* updates.download;
          assert.isTrue(retry.accepted);
          assert.isTrue(retry.completed);
        }),
      ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
    }),
  );

  it.effect("marks the backend stop for an install as an update restart", () => {
    let markersAtStop: ReadonlyArray<string> = [];
    let inProgressAtStop: string | undefined;
    const harness = makeHarness({
      stopBackend: Effect.sync(() => {
        markersAtStop = [...harness.updateRestartMarkers];
        inProgressAtStop = harness.updateInProgressMarker();
      }),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(1_000);
        const environment = yield* DesktopEnvironment.DesktopEnvironment;
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;

        assert.isTrue((yield* updates.install).accepted);
        assert.deepEqual(markersAtStop, [
          environment.path.join(environment.baseDir, "runtime", DESKTOP_UPDATE_RESTART_MARKER_FILE),
        ]);
        // SSH launchers wait on this until the replacement backend publishes its runtime.
        assert.deepEqual(JSON.parse(inProgressAtStop ?? "null"), {
          startedAt: 1_000,
          expiresAt: 61_000,
        });
        assert.isDefined(harness.updateInProgressMarker());
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("flags an install that did not apply and keeps the flag through checks", () => {
    const harness = makeHarness({
      installRecord: JSON.stringify({ fromVersion: "1.2.3", targetVersion: "1.2.4" }),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        assert.equal((yield* updates.getState).notAppliedVersion, "1.2.4");
        assert.isDefined(harness.previousInstallRecord());

        harness.emit("update-available", { version: "1.2.4" });
        yield* flushCallbacks;
        const state = yield* updates.getState;
        assert.equal(state.status, "available");
        assert.equal(state.notAppliedVersion, "1.2.4");
        yield* TestClock.adjust("15 seconds");
        assert.equal(harness.downloadCount(), 0);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  // regression: #52086 a launch while the Windows installer was still running flagged a failure
  it.effect("waits for a recent install to finish before flagging it as not applied", () => {
    const harness = makeHarness({
      checkForUpdates: Effect.sync(() => harness.emit("update-available", { version: "1.2.4" })),
      installRecord: JSON.stringify({
        fromVersion: "1.2.3",
        targetVersion: "1.2.4",
        startedAt: 1_000,
      }),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(31_000);
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        assert.isUndefined((yield* updates.getState).notAppliedVersion);
        assert.isDefined(harness.previousInstallRecord());

        yield* TestClock.adjust("5 minutes");
        assert.equal((yield* updates.getState).notAppliedVersion, "1.2.4");
        assert.equal(harness.downloadCount(), 0);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  // regression: #19291 an install that did apply was still flagged as not applied
  it.effect("does not flag an install that applied", () => {
    const harness = makeHarness({
      installRecord: JSON.stringify({ fromVersion: "1.2.2", targetVersion: "1.2.3" }),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        assert.isUndefined((yield* updates.getState).notAppliedVersion);
        yield* updates.markStartupHealthy;
        assert.equal((yield* updates.getState).updatedVersion, "1.2.3");
        assert.isUndefined(harness.previousInstallRecord());
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect.each(["staged", "failed", "error event"] as const)(
    "overlaps native preparation with backend stop and waits before committing or recovering (%s)",
    (outcome) =>
      Effect.gen(function* () {
        const stopping = yield* Deferred.make<void>();
        const stopped = yield* Deferred.make<void>();
        const staged = yield* Deferred.make<void>();
        const harness = makeHarness({
          stopBackend: Deferred.succeed(stopping, undefined).pipe(
            Effect.andThen(Deferred.await(stopped)),
          ),
          prepareInstall: Effect.gen(function* () {
            yield* Deferred.await(stopping);
            const cause = new Error("Squirrel rejected the archive");
            if (outcome === "failed") harness.emit("error", cause);
            yield* Deferred.succeed(staged, undefined);
            if (outcome === "failed") {
              return yield* new ElectronUpdater.ElectronUpdaterQuitAndInstallError({
                channel: "latest",
                isSilent: true,
                isForceRunAfter: true,
                cause,
              });
            }
          }),
        });
        yield* Effect.scoped(
          Effect.gen(function* () {
            const updates = yield* DesktopUpdates.DesktopUpdates;
            yield* updates.configure;
            yield* nextPublishedState(() =>
              harness.emit("update-downloaded", { version: "1.2.4" }),
            );
            const installing = yield* updates.install.pipe(Effect.forkChild);
            yield* Deferred.await(staged);
            if (outcome === "error event") harness.emit("error", new Error("Installer failed"));
            assert.notInclude(harness.installSteps, "startBackend");
            assert.equal(harness.quitAndInstalls(), 0);
            yield* Deferred.succeed(stopped, undefined);
            yield* Fiber.join(installing);
            if (outcome !== "staged") {
              assert.deepEqual(harness.installSteps, ["closeSshTunnels", "startBackend"]);
              assert.equal((yield* updates.getState).errorContext, "install");
              assert.isUndefined(harness.updateInProgressMarker());
            } else {
              assert.equal(harness.quitAndInstalls(), 1);
            }
          }),
        ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
      }),
  );

  // regression: #20103 Squirrel.Mac renamed the app on a channel switch and could not relaunch it
  it.effect("keeps the installed macOS app name when installing an update", () => {
    const harness = makeHarness();
    const statePath = `/tmp/t3-desktop-updates-home-${process.pid}/Library/Caches/com.foxapp.desktop.ShipIt/ShipItState.plist`;
    const staged = {
      targetBundleURL: "file:///Applications/T3%20Code%20(Nightly).app/",
      launchAfterInstallation: false,
    };
    harness.files.set(statePath, JSON.stringify({ ...staged, useUpdateBundleName: true }));

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;
        yield* updates.install;
        assert.equal(harness.quitAndInstalls(), 1);
        assert.deepEqual(JSON.parse(harness.files.get(statePath) ?? ""), {
          ...staged,
          useUpdateBundleName: false,
        });
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("keeps windows and restarts backends when quitAndInstall fails", () => {
    const harness = makeHarness({
      quitAndInstall: Effect.fail(
        new ElectronUpdater.ElectronUpdaterQuitAndInstallError({
          channel: "latest",
          isSilent: true,
          isForceRunAfter: true,
          cause: new Error("installer refused"),
        }),
      ),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const desktopState = yield* DesktopState.DesktopState;
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;

        const result = yield* updates.install;
        assert.isTrue(result.accepted);
        assert.equal(
          result.state.message,
          "Electron updater failed to quit and install the update on channel latest (silent: true, force run after: true). Error: installer refused",
        );
        assert.isFalse(yield* Ref.get(desktopState.quitting));
        assert.deepEqual(harness.installSteps, [
          "closeSshTunnels",
          "quitAndInstall",
          "startBackend",
        ]);
        assert.equal(harness.updateRestartMarkers.size, 0);
        assert.isUndefined(harness.updateInProgressMarker());
        assert.equal(harness.installRecords.size, 0);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("restores only desired-running instances after an installer error event", () => {
    const starts: string[] = [];
    const stops: string[] = [];
    const makeInstance = (id: DesktopBackendPool.BackendInstanceId, initiallyRunning: boolean) => {
      let desiredRunning = initiallyRunning;
      return {
        id,
        label: Effect.succeed(id),
        currentConfig: Effect.succeedNone,
        start: Effect.sync(() => {
          starts.push(id);
          desiredRunning = true;
        }),
        stop: () =>
          Effect.sync(() => {
            stops.push(id);
            desiredRunning = false;
          }),
        snapshot: Effect.sync(() => ({
          desiredRunning,
          ready: false,
          activePid: Option.none(),
          restartAttempt: 0,
          restartScheduled: false,
        })),
        waitForReady: () => Effect.succeed(true),
      } satisfies DesktopBackendPool.DesktopBackendInstance;
    };
    const primary = makeInstance(DesktopBackendPool.PRIMARY_INSTANCE_ID, false);
    const wsl = makeInstance(DesktopBackendPool.BackendInstanceId("wsl:default"), true);
    const harness = makeHarness({ backendInstances: [primary, wsl] });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;

        yield* updates.install;
        assert.sameMembers(stops, [primary.id, wsl.id]);
        assert.isFalse((yield* wsl.snapshot).desiredRunning);
        const { changes } = yield* updates.subscribe;
        const recovered = yield* Stream.runHead(changes).pipe(Effect.forkChild);
        yield* flushCallbacks;
        harness.emit("error", new Error("native installer refused"));
        const failed = Option.getOrThrow(yield* Fiber.join(recovered));
        assert.equal(failed.errorContext, "install");
        assert.equal(
          failed.message,
          "Desktop updater install operation reported an error. Error: native installer refused",
        );

        assert.deepEqual(starts, [wsl.id]);
        assert.isFalse((yield* primary.snapshot).desiredRunning);
        assert.isTrue((yield* wsl.snapshot).desiredRunning);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("persists channel changes through the settings service", () => {
    const harness = makeHarness();

    return Effect.scoped(
      Effect.gen(function* () {
        const settings = yield* DesktopAppSettings.DesktopAppSettings;
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        const state = yield* updates.setChannel("nightly");
        const persistedSettings = yield* settings.get;

        assert.equal(state.channel, "nightly");
        assert.equal(persistedSettings.updateChannel, "nightly");
        assert.equal(persistedSettings.updateChannelConfiguredByUser, true);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("offers older releases only to checks that leave the running build's track", () => {
    const harness = makeHarness({ beforeSetUpdateChannel: Effect.void });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        const before = harness.checkAllowedDowngrade.length;
        yield* updates.setChannel("nightly");
        yield* updates.setChannel("latest");
        yield* updates.check("remote-update", { allowDowngrade: true });

        // Back on its own Stable track the build never needs an older release.
        assert.deepEqual(harness.checkAllowedDowngrade.slice(before), [true, false, true]);
        assert.isFalse(harness.allowDowngrade());
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("offers nothing below a track switch's checked release", () => {
    const harness = makeHarness({
      appVersion: "1.2.4-nightly.20261027.1",
      beforeSetUpdateChannel: Effect.void,
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* updates.setChannel("latest", { minimumVersion: "1.2.3" });

        harness.emit("update-available", { version: "1.2.2" });
        yield* flushCallbacks;
        assert.isNull((yield* updates.getState).availableVersion);
        harness.emit("update-downloaded", { version: "1.2.2" });
        yield* flushCallbacks;
        assert.isNull((yield* updates.getState).downloadedVersion);

        harness.emit("update-available", { version: "1.2.3" });
        yield* flushCallbacks;
        assert.equal((yield* updates.getState).availableVersion, "1.2.3");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("keeps a track switch's older release offered through later polls", () => {
    const harness = makeHarness({
      appVersion: "1.2.4-nightly.20261027.1",
      metered: true,
      beforeSetUpdateChannel: Effect.void,
      // The updater offers an older release only while downgrades are allowed.
      checkForUpdates: Effect.sync(() => {
        if (harness.allowDowngrade()) harness.emit("update-available", { version: "1.2.3" });
        else harness.emit("update-not-available");
      }),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* TestClock.adjust("15 seconds");
        yield* updates.setChannel("latest", { minimumVersion: "1.2.3" });
        yield* flushCallbacks;
        assert.equal((yield* updates.getState).availableVersion, "1.2.3");

        const checks = harness.checkCount();
        yield* TestClock.adjust("1 hour");
        assert.equal(harness.checkCount(), checks + 1);
        const state = yield* updates.getState;
        assert.equal(state.status, "available");
        assert.equal(state.availableVersion, "1.2.3");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("keeps a saved Nightly track across a restart without crossing on its own", () => {
    // A Stable build whose switch to Nightly was refused before the app quit; its floor is gone.
    const harness = makeHarness({ savedChannel: "nightly" });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* updates.check("startup");
        const state = yield* nextPublishedState(() =>
          harness.emit("update-available", { version: "1.2.4-nightly.20261027.1" }),
        );
        assert.equal(state.channel, "nightly");
        assert.isNull(state.availableVersion);
        assert.equal(state.status, "error");
        assert.equal(state.errorContext, "check");
        assert.isTrue(state.canRetry);
        assert.deepEqual(state.trackMismatch, { buildChannel: "latest" });
        assert.deepEqual(harness.checkAllowedDowngrade, [false]);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });
});

describe("describeUpdateErrorCause", () => {
  it("removes URLs, credentials, response bodies, and headers from summaries", () => {
    const messages = [
      "Cannot download https://user:url-secret@example.com/update?token=query-secret, status 403",
      "Request failed: Bearer bearer-secret",
      "Request failed: Basic basic-secret",
      "Request failed: Authorization: Bearer header-secret",
      "Request failed: Cookie=session-secret",
      "Request failed: api_key=\"key-secret\" password='password-secret' access_token=token-secret",
      '404 Not Found\n{"body":"body-secret"}\nHeaders: cookie=header-secret',
      "Request failed\rHeaders: cookie=header-secret",
    ];

    for (const message of messages) {
      const summary = DesktopUpdates.describeUpdateErrorCause(new Error(message));
      assert.include(summary, "Error:");
      assert.notInclude(summary, "secret");
      assert.notInclude(summary, "https://");
      assert.notInclude(summary, "Headers:");
    }
    assert.equal(
      DesktopUpdates.describeUpdateErrorCause("404 Not Found\nbody-secret"),
      "404 Not Found",
    );
  });
});

describe("DesktopUpdates under a managed policy", () => {
  const message = "Example Corp manages Fox updates.";
  const managed = (
    policy: Partial<DesktopUpdatePolicy.UpdatePolicy>,
  ): DesktopUpdatePolicy.UpdatePolicy => ({
    ...DesktopUpdatePolicy.unmanagedUpdatePolicy,
    message,
    ...policy,
  });

  it.effect("never checks when updates are off", () => {
    const harness = makeHarness({ policy: managed({ mode: "off" }) });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* TestClock.adjust("10 minutes");

        const state = yield* updates.getState;
        assert.equal(state.status, "disabled");
        assert.equal(state.message, message);
        assert.isFalse((yield* updates.check("menu")).checked);
        assert.deepEqual(yield* updates.disabledReason, Option.some(message));
        assert.equal(harness.checkCount(), 0);
        assert.equal(harness.listenerCount(), 0);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("never reads an administrator's mirror while Fox publishes nothing to mirror", () => {
    const harness = makeHarness({
      policy: managed({ feedUrl: "https://updates.example.com/t3code" }),
      published: false,
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* TestClock.adjust("10 minutes");

        const state = yield* updates.getState;
        assert.equal(state.status, "disabled");
        assert.equal(state.message, FOX_UPDATES_OFF);
        assert.isFalse((yield* updates.check("menu")).checked);
        assert.equal(harness.checkCount(), 0);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect.each([
    { build: "release", published: true, status: "on" },
    { build: "developer", published: false, status: "disabled" },
  ])(
    "the switch for developers turns updates off in a $build build: $status",
    ({ published, status }) => {
      const harness = makeHarness({ published, env: { T3CODE_DISABLE_AUTO_UPDATE: "true" } });

      return Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;
          const state = yield* updates.getState;
          assert.equal(state.status === "disabled", status === "disabled", state.message ?? "");
        }),
      ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
    },
  );

  it.effect("updates from the administrator's feed", () => {
    const harness = makeHarness({
      policy: managed({ feedUrl: "https://updates.example.com/t3code" }),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        assert.equal((yield* updates.getState).status, "idle");
        assert.deepEqual(harness.feedUrls(), [
          { provider: "generic", url: "https://updates.example.com/t3code" },
        ]);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("refuses the nightly channel without nightly", () => {
    const harness = makeHarness({ policy: managed({ allowNightly: false }) });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        const error = yield* updates.setChannel("nightly").pipe(Effect.flip);
        assert.equal(error._tag, "DesktopUpdateChannelManagedError");
        assert.equal((yield* updates.getState).channel, "latest");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("holds a nightly install until its user switches to stable", () => {
    const harness = makeHarness({
      appVersion: "1.2.3-nightly.20261028.1",
      // A managed app ignores the mock feed, so give it a real one.
      policy: managed({ allowNightly: false, feedUrl: "https://updates.example.com/t3code" }),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* TestClock.adjust("10 minutes");

        const held = yield* updates.getState;
        assert.equal(held.channel, "nightly");
        assert.equal(held.status, "disabled");
        assert.include(held.message ?? "", message);
        assert.isTrue(held.channelBlockedByPolicy);
        assert.isTrue((yield* encodeUpdateState(held)).channelBlockedByPolicy);
        assert.isFalse((yield* updates.check("menu")).checked);
        assert.equal(harness.checkCount(), 0);

        const stable = yield* updates.setChannel("latest");
        assert.equal(stable.channel, "latest");
        assert.isTrue(stable.enabled);
        assert.isUndefined(stable.channelBlockedByPolicy);
        assert.equal(harness.checkCount(), 1);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });
});
