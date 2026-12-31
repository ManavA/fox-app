import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopState from "./DesktopState.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronTheme from "../electron/ElectronTheme.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopUpdates from "../updates/DesktopUpdates.ts";

import { createInitialDesktopUpdateState } from "../updates/updateMachine.ts";
import {
  listen,
  resolveNewerDataOffer,
  resolveStartupRecoveryOffer,
} from "./DesktopStartupRecovery.ts";

const joinOnly = {
  join: (...parts: ReadonlyArray<string>) => parts.join("/"),
} as Path.Path;

const updateState = (patch: Partial<DesktopUpdateState>): DesktopUpdateState => ({
  ...createInitialDesktopUpdateState(
    "0.1.3",
    { hostArch: "arm64", appArch: "arm64", runningUnderArm64Translation: false },
    "latest",
  ),
  enabled: true,
  ...patch,
});

it("does not offer a downgrade after a startup failure", () => {
  expect(
    resolveStartupRecoveryOffer(
      updateState({ status: "downloaded", downloadedVersion: "0.1.2" }),
      "generic",
    ),
  ).toEqual({ _tag: "Releases" });
});

it("offers a new start when the server ended again and again and there is no update", () => {
  expect(resolveStartupRecoveryOffer(updateState({ status: "up-to-date" }), "stops-early")).toEqual(
    {
      _tag: "Restart",
    },
  );
  expect(
    resolveStartupRecoveryOffer(
      updateState({ status: "available", availableVersion: "0.1.4" }),
      "stops-early",
    ),
  ).toEqual({ _tag: "Update", version: "0.1.4" });
});

it("offers only a Fox that can open the newer data", () => {
  const newer = { databaseHead: 204, buildHead: 185, version: "2.0.0-beta.5" };
  const other = { path: "/Applications/Fox.app", version: "2.0.0-beta.5" };
  const available = (availableVersion: string) =>
    updateState({ status: "available", availableVersion });
  expect(resolveNewerDataOffer(available("2.0.0"), newer, other)).toEqual({
    _tag: "Open",
    ...other,
  });
  expect(resolveNewerDataOffer(available("2.0.0"), newer, undefined)).toEqual({ _tag: "Checking" });
  expect(resolveNewerDataOffer(available("2.0.0"), newer, null)).toEqual({
    _tag: "Update",
    version: "2.0.0",
  });
  expect(resolveNewerDataOffer(available("1.9.0"), newer, null)).toEqual({ _tag: "Latest" });
  const failed = { ...newer, failed: true };
  expect(resolveNewerDataOffer(available("2.0.0-beta.5"), failed, null)).toEqual({
    _tag: "Latest",
  });
});

it.effect.each([false, true])("shows a refusal after a crash (started: %s)", (started) =>
  Effect.scoped(
    Effect.gen(function* () {
      const checked = yield* Deferred.make<void>();
      const mainSeen = yield* Deferred.make<void>();
      const closed = yield* Deferred.make<void>();
      const loaded = yield* Queue.unbounded<string>();
      const main = {
        isDestroyed: () => false,
        isVisible: () => true,
      } as unknown as Electron.BrowserWindow;
      const recovery = {
        isDestroyed: () => false,
        close: () => Deferred.doneUnsafe(closed, Effect.void),
        loadURL: (url: string) => {
          Queue.offerUnsafe(loaded, decodeURIComponent(url));
          return Promise.resolve();
        },
        once: () => {},
        webContents: { setWindowOpenHandler: () => {}, on: () => {} },
      } as unknown as Electron.BrowserWindow;
      const state = yield* DesktopState.DesktopState;
      if (started) yield* SubscriptionRef.set(state.primaryBackendStartup, { _tag: "Ready" });
      yield* listen(Effect.void, Effect.void).pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeServices.layer,
            Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
              appVersion: "0.1.3",
              stateDir: "/task/none",
              path: joinOnly,
              logDir: "/task/logs",
            } as DesktopEnvironment.DesktopEnvironment["Service"]),
            Layer.succeed(ElectronApp.ElectronApp, {
              on: () => Effect.void,
            } as unknown as ElectronApp.ElectronApp["Service"]),
            Layer.succeed(
              ElectronShell.ElectronShell,
              {} as ElectronShell.ElectronShell["Service"],
            ),
            Layer.succeed(ElectronTheme.ElectronTheme, {
              shouldUseDarkColors: Effect.succeed(false),
            } as ElectronTheme.ElectronTheme["Service"]),
            Layer.succeed(ElectronWindow.ElectronWindow, {
              main: Deferred.succeed(mainSeen, undefined).pipe(Effect.as(Option.some(main))),
              create: () => Effect.succeed(recovery),
              reveal: () => Effect.void,
            } as unknown as ElectronWindow.ElectronWindow["Service"]),
            Layer.succeed(DesktopUpdates.DesktopUpdates, {
              subscribe: Effect.succeed({
                latest: updateState({ status: "up-to-date" }),
                changes: Stream.empty,
              }),
              check: () => Deferred.succeed(checked, undefined),
            } as unknown as DesktopUpdates.DesktopUpdates["Service"]),
          ),
        ),
      );
      if (started) yield* Deferred.await(mainSeen);
      yield* SubscriptionRef.set(state.primaryBackendStartup, {
        _tag: "Failing",
        reason: "Server failed before readiness",
        kind: "generic",
        output: "Failure details",
      });
      yield* Deferred.await(checked);
      if (!started) expect(yield* Queue.take(loaded)).toContain("Failure details");
      yield* SubscriptionRef.set(state.primaryBackendStartup, {
        _tag: "Failing",
        reason: "Server refused startup",
        kind: "incompatible-database",
        output: "Conflicting migration",
      });
      const html = yield* Queue.take(loaded);
      expect(html).toContain("Conflicting migration");
      expect(html).not.toContain("tries again");
      yield* SubscriptionRef.set(state.primaryBackendStartup, { _tag: "Ready" });
      yield* Deferred.await(closed);
    }),
  ).pipe(Effect.provide(DesktopState.layer)),
);

it.effect(
  "explains a server that keeps ending, also over a visible window, and starts it on request",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const loaded = yield* Queue.unbounded<string>();
        const retried = yield* Deferred.make<void>();
        const mainSeen = yield* Deferred.make<void>();
        let navigate: ((event: { preventDefault: () => void }, url: string) => void) | undefined;
        const recovery = {
          isDestroyed: () => false,
          close: () => {},
          loadURL: (url: string) => {
            Queue.offerUnsafe(loaded, decodeURIComponent(url));
            return Promise.resolve();
          },
          once: () => {},
          webContents: {
            setWindowOpenHandler: () => {},
            on: (_event: string, listener: typeof navigate) => {
              navigate = listener;
            },
          },
        } as unknown as Electron.BrowserWindow;
        const main = {
          isDestroyed: () => false,
          isVisible: () => true,
        } as unknown as Electron.BrowserWindow;
        const state = yield* DesktopState.DesktopState;
        yield* SubscriptionRef.set(state.primaryBackendStartup, { _tag: "Ready" });
        yield* listen(Deferred.succeed(retried, undefined), Effect.void).pipe(
          Effect.provide(
            Layer.mergeAll(
              NodeServices.layer,
              Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
                appVersion: "0.1.3",
                stateDir: "/task/none",
                path: joinOnly,
                logDir: "/task/logs",
              } as DesktopEnvironment.DesktopEnvironment["Service"]),
              Layer.succeed(ElectronApp.ElectronApp, {
                on: () => Effect.void,
              } as unknown as ElectronApp.ElectronApp["Service"]),
              Layer.succeed(
                ElectronShell.ElectronShell,
                {} as ElectronShell.ElectronShell["Service"],
              ),
              Layer.succeed(ElectronTheme.ElectronTheme, {
                shouldUseDarkColors: Effect.succeed(false),
              } as ElectronTheme.ElectronTheme["Service"]),
              Layer.succeed(ElectronWindow.ElectronWindow, {
                main: Deferred.succeed(mainSeen, undefined).pipe(Effect.as(Option.some(main))),
                create: () => Effect.succeed(recovery),
                reveal: () => Effect.void,
              } as unknown as ElectronWindow.ElectronWindow["Service"]),
              Layer.succeed(DesktopUpdates.DesktopUpdates, {
                subscribe: Effect.succeed({
                  latest: updateState({ status: "up-to-date" }),
                  changes: Stream.empty,
                }),
                check: () => Effect.void,
              } as unknown as DesktopUpdates.DesktopUpdates["Service"]),
            ),
          ),
        );
        yield* Deferred.await(mainSeen);
        yield* SubscriptionRef.set(state.primaryBackendStartup, {
          _tag: "Failing",
          reason: "The server ended again (code=1).",
          kind: "stops-early",
          output: "lost its database",
        });
        const html = yield* Queue.take(loaded);
        expect(html).toContain("The server ended again (code=1).");
        expect(html).toContain("lost its database");
        expect(html).toContain("Try again");
        expect(html).toContain("Open releases");
        expect(html).not.toContain("tries again in the background");
        navigate!({ preventDefault: () => {} }, "https://startup-recovery.invalid/retry");
        yield* Deferred.await(retried);
      }),
    ).pipe(Effect.provide(DesktopState.layer)),
);

it.effect(
  "installs the build the update action downloaded, not the one it offered, and links to Fox's releases",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const installed = yield* Deferred.make<string>();
        const opened = yield* Deferred.make<string>();
        const shown = yield* Deferred.make<void>();
        let navigate: ((event: { preventDefault: () => void }, url: string) => void) | undefined;
        const recovery = {
          isDestroyed: () => false,
          loadURL: () => Promise.resolve(),
          once: () => {},
          webContents: {
            setWindowOpenHandler: () => {},
            on: (_event: string, listener: typeof navigate) => {
              navigate = listener;
              Deferred.doneUnsafe(shown, Effect.void);
            },
          },
        } as unknown as Electron.BrowserWindow;
        const offered = updateState({ status: "available", availableVersion: "0.1.4" });
        const state = yield* DesktopState.DesktopState;
        yield* listen(Effect.void, Effect.void).pipe(
          Effect.provide(
            Layer.mergeAll(
              NodeServices.layer,
              Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
                appVersion: "0.1.3",
                stateDir: "/task/none",
                path: joinOnly,
                logDir: "/task/logs",
              } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]),
              Layer.succeed(ElectronApp.ElectronApp, {
                on: () => Effect.void,
              } as unknown as ElectronApp.ElectronApp["Service"]),
              Layer.succeed(ElectronShell.ElectronShell, {
                openExternal: (url: string) => Deferred.succeed(opened, url),
              } as unknown as ElectronShell.ElectronShell["Service"]),
              Layer.succeed(ElectronTheme.ElectronTheme, {
                shouldUseDarkColors: Effect.succeed(false),
              } as ElectronTheme.ElectronTheme["Service"]),
              Layer.succeed(ElectronWindow.ElectronWindow, {
                main: Effect.succeedNone,
                create: () => Effect.succeed(recovery),
              } as unknown as ElectronWindow.ElectronWindow["Service"]),
              Layer.succeed(DesktopUpdates.DesktopUpdates, {
                subscribe: Effect.succeed({ latest: offered, changes: Stream.empty }),
                check: () => Effect.void,
                getState: Effect.succeed(offered),
                // A release published since the offer: the download fetches it instead.
                download: Effect.succeed({
                  accepted: true,
                  completed: true,
                  state: updateState({ status: "downloaded", downloadedVersion: "0.1.5" }),
                }),
                installPrepared: (version: string) => Deferred.succeed(installed, version),
              } as unknown as DesktopUpdates.DesktopUpdates["Service"]),
            ),
          ),
        );
        yield* SubscriptionRef.set(state.primaryBackendStartup, {
          _tag: "Failing",
          reason: "Server failed before readiness",
          kind: "incompatible-database",
          output: "Failure details",
        });
        yield* Deferred.await(shown);
        navigate!({ preventDefault: () => {} }, "https://startup-recovery.invalid/update");
        expect(yield* Deferred.await(installed)).toBe("0.1.5");
        navigate!({ preventDefault: () => {} }, "https://startup-recovery.invalid/releases");
        expect(yield* Deferred.await(opened)).toBe("https://github.com/ManavA/fox-app/releases");
      }),
    ).pipe(Effect.provide(DesktopState.layer)),
);

it.effect("asks for the missing drive, tries again on request, and never offers an update", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const loaded = yield* Queue.unbounded<string>();
      const retried = yield* Deferred.make<void>();
      const checked = yield* Deferred.make<void>();
      let navigate: ((event: { preventDefault: () => void }, url: string) => void) | undefined;
      const recovery = {
        isDestroyed: () => false,
        loadURL: (url: string) => {
          Queue.offerUnsafe(loaded, decodeURIComponent(url));
          return Promise.resolve();
        },
        once: () => {},
        webContents: {
          setWindowOpenHandler: () => {},
          on: (_event: string, listener: typeof navigate) => {
            navigate = listener;
          },
        },
      } as unknown as Electron.BrowserWindow;
      const state = yield* DesktopState.DesktopState;
      yield* listen(Deferred.succeed(retried, undefined), Effect.void).pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeServices.layer,
            Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
              appVersion: "0.1.3",
              stateDir: "/task/none",
              path: joinOnly,
              logDir: "/task/logs",
            } as DesktopEnvironment.DesktopEnvironment["Service"]),
            Layer.succeed(ElectronApp.ElectronApp, {
              on: () => Effect.void,
            } as unknown as ElectronApp.ElectronApp["Service"]),
            Layer.succeed(
              ElectronShell.ElectronShell,
              {} as ElectronShell.ElectronShell["Service"],
            ),
            Layer.succeed(ElectronTheme.ElectronTheme, {
              shouldUseDarkColors: Effect.succeed(false),
            } as ElectronTheme.ElectronTheme["Service"]),
            Layer.succeed(ElectronWindow.ElectronWindow, {
              main: Effect.succeedNone,
              create: () => Effect.succeed(recovery),
              reveal: () => Effect.void,
            } as unknown as ElectronWindow.ElectronWindow["Service"]),
            Layer.succeed(DesktopUpdates.DesktopUpdates, {
              subscribe: Effect.succeed({
                latest: updateState({ status: "available", availableVersion: "0.1.4" }),
                changes: Stream.empty,
              }),
              check: () => Deferred.succeed(checked, undefined),
            } as unknown as DesktopUpdates.DesktopUpdates["Service"]),
          ),
        ),
      );
      const missing = {
        _tag: "Failing",
        reason: "The drive “My Disk” is not connected.",
        kind: "missing-folder",
        output: "",
      } as const;
      yield* SubscriptionRef.set(state.primaryBackendStartup, missing);
      const html = yield* Queue.take(loaded);
      expect(html).toContain("“My Disk” is not connected");
      expect(html).toContain("Try again");
      expect(html).toContain("Quit");
      expect(html).not.toMatch(/releases|0\.1\.4|update/i);

      navigate!({ preventDefault: () => {} }, "https://startup-recovery.invalid/retry");
      yield* Deferred.await(retried);
      expect(yield* Queue.take(loaded)).toContain("Trying again…");
      yield* SubscriptionRef.set(state.primaryBackendStartup, { ...missing });
      expect(yield* Queue.take(loaded)).toBe(html);
      expect(yield* Deferred.isDone(checked)).toBe(false);

      // With the drive back, a crash is an ordinary failure again.
      yield* SubscriptionRef.set(state.primaryBackendStartup, {
        ...missing,
        kind: "generic",
        reason: "Server crashed",
      });
      expect(yield* Queue.take(loaded)).toContain("Update to 0.1.4");
      yield* Deferred.await(checked);
    }),
  ).pipe(Effect.provide(DesktopState.layer)),
);
