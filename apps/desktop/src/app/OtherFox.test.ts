import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import { findOlderCopies, markNoticeShown, readNotice, revealCopies } from "./OlderFoxNotice.ts";
import * as DesktopState from "./DesktopState.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as MacPermissions from "../permissions/MacPermissions.ts";
import { findOtherFox, openOtherFox } from "./OtherFox.ts";

const TEAM = "ABCDE12345";

/** Answers like macOS for bundles in a temporary folder: `signed` names the ones that pass. */
const makeMac = Effect.fn(function* (options: { readonly signed: Record<string, string> }) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "fox-other-" }));
  const place = (name: string) => path.join(root, name);
  for (const name of ["Self.app", ...Object.keys(options.signed), "Fake.app"]) {
    yield* fs.makeDirectory(place(name), { recursive: true });
  }
  const opened: Array<string> = [];
  const spawner = ChildProcessSpawner.make((command) => {
    if (command._tag !== "StandardCommand") return Effect.die("unexpected pipe");
    const args = command.args.map(String);
    const target = args.at(-1)!;
    const name = path.basename(target.replace("/Contents/Info.plist", ""));
    let code = 0;
    let stdout = "";
    if (command.command.endsWith("codesign") && args[0] === "-dv") {
      stdout = `Identifier=com.foxapp.desktop\nTeamIdentifier=${TEAM}\n`;
    } else if (command.command.endsWith("codesign")) {
      expect(args[1]).toContain(`certificate leaf[subject.OU] = "${TEAM}"`);
      expect(args[1]).toContain('identifier "com.foxapp.desktop"');
      code = options.signed[name] === undefined ? 1 : 0;
    } else if (command.command.endsWith("plutil")) {
      stdout = args[1] === "FoxReleaseVersion" ? (options.signed[name] ?? "") : "";
    } else if (command.command.endsWith("mdfind")) {
      stdout = [...Object.keys(options.signed), "Self.app"].map(place).join("\n");
    } else {
      opened.push(target);
    }
    return Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitStatus: Effect.succeed({
          _tag: "Exited",
          code: ChildProcessSpawner.ExitCode(code),
        }),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(code)),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        stdin: Sink.drain,
        stdout: Stream.make(new TextEncoder().encode(stdout)),
        stderr: Stream.empty,
        all: Stream.make(new TextEncoder().encode(stdout)),
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
        unref: Effect.succeed(Effect.void),
      }),
    );
  });
  const layer = Layer.mergeAll(
    Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
    Layer.succeed(HostProcess.ExecutablePath, `${place("Self.app")}/Contents/MacOS/Fox`),
    Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
      platform: "darwin",
      appUserModelId: "com.foxapp.desktop",
      appVersion: "2.0.0-beta.6",
      stateDir: root,
      path,
    } as DesktopEnvironment.DesktopEnvironment["Service"]),
  );
  return { fs, place, layer, opened };
});

it.layer(NodeServices.layer)("other Fox apps on macOS", (it) => {
  it.effect("opens only a noted Fox with this app's identifier and team", () =>
    Effect.gen(function* () {
      const mac = yield* makeMac({ signed: { "Newer.app": "2.0.0-beta.7" } });
      yield* Effect.gen(function* () {
        const any = () => true;
        const newer = { path: mac.place("Newer.app"), version: "2.0.0-beta.7" };
        expect(yield* findOtherFox(newer.path, any)).toEqual(newer);
        expect(yield* findOtherFox(mac.place("Gone.app"), any)).toBeUndefined();
        expect(yield* findOtherFox(mac.place("Fake.app"), any)).toBeUndefined();
        expect(yield* findOtherFox("/bin/sh", any)).toBeUndefined();
        expect(yield* findOtherFox(mac.place("Self.app"), any)).toBeUndefined();

        expect(yield* openOtherFox({ path: mac.place("Fake.app"), version: "9.0.0" })).toBe(false);
        expect(yield* openOtherFox({ path: "/bin/sh", version: "9.0.0" })).toBe(false);
        expect(mac.opened).toEqual([]);
        expect(yield* openOtherFox(newer)).toBe(true);
        expect(mac.opened).toEqual([newer.path]);
      }).pipe(Effect.provide(mac.layer));
    }),
  );

  it.effect("tells once about the older copies after a start that changed the data", () =>
    Effect.gen(function* () {
      const mac = yield* makeMac({
        signed: { "Older.app": "0.1.18", "Newer.app": "2.0.0-beta.7" },
      });
      const last = {
        version: "2.0.0-beta.6",
        app: mac.place("Self.app"),
        migrationHead: 215,
        openedAt: "2026-12-31T00:00:00.000Z",
      };
      const note = (value: object) =>
        mac.fs.writeFileString(mac.place("last-used-by.json"), JSON.stringify(value));
      yield* Effect.gen(function* () {
        yield* note({ format: 1, last, others: [] });
        expect(yield* findOlderCopies()).toBeUndefined();
        yield* note({ format: 1, last: { ...last, upgradedFrom: 204 }, others: [] });
        const found = yield* findOlderCopies();
        expect(found?.places).toEqual([mac.place("Older.app")]);
        yield* found!.markTold;
        expect(yield* findOlderCopies()).toBeUndefined();
      }).pipe(Effect.provide(mac.layer));
    }),
  );

  it.effect("keeps the notice pending until the permission card closes and delivers it once", () =>
    Effect.gen(function* () {
      const mac = yield* makeMac({ signed: {} });
      const cardOpen = yield* Ref.make(false);
      const marks = yield* Ref.make(0);
      const revealed: string[] = [];
      yield* Effect.gen(function* () {
        const state = yield* DesktopState.DesktopState;
        const permissions = yield* MacPermissions.MacPermissions;
        const places = [mac.place("Older.app"), mac.place("Another.app")];
        yield* Ref.set(state.olderFoxNotice, {
          status: "available",
          places,
          markTold: Ref.update(marks, (count) => count + 1),
        });
        yield* permissions.openCard(null);
        expect(yield* readNotice()).toEqual({ status: "pending" });
        expect(yield* Ref.get(marks)).toBe(0);
        yield* revealCopies();
        expect(revealed).toEqual([]);
        yield* Ref.set(cardOpen, false);
        expect(yield* readNotice()).toMatchObject({ status: "ready" });
        expect(yield* Ref.get(marks)).toBe(0);
        expect(yield* readNotice()).toMatchObject({
          status: "ready",
          title: "Older copies of Fox are still on this computer.",
          actionLabel: "Show in Finder",
        });
        yield* Effect.all([markNoticeShown(), markNoticeShown()], { concurrency: 2 });
        expect(yield* Ref.get(marks)).toBe(1);
        expect(yield* readNotice()).toEqual({ status: "done" });
        yield* revealCopies();
        expect(revealed).toEqual(places);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            mac.layer,
            DesktopState.layer,
            Layer.succeed(MacPermissions.MacPermissions, {
              read: Effect.succeed(null),
              openCard: () => Ref.set(cardOpen, true).pipe(Effect.as(true)),
              isCardOpen: Ref.get(cardOpen),
              resumeCard: Effect.void,
            }),
            Layer.succeed(ElectronShell.ElectronShell, {
              openExternal: () => Effect.succeed(false),
              openSystemSettings: () => Effect.succeed(false),
              copyText: () => Effect.void,
              showItemInFolder: (place) =>
                Effect.sync(() => {
                  revealed.push(place);
                }),
            }),
          ),
        ),
      );
    }),
  );
});
