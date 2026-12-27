import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import type { DesktopReplacedApp } from "@t3tools/contracts/computerControl";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { findReplaced, moveReplacing } from "./MoveToApplications.ts";

const FOX = "com.foxapp.desktop";

/** A real folder with this Fox 1.2.0 in Downloads and, if given, an app of its name in Applications. */
const withMac = <A, E, R>(
  installed: { readonly id: string; readonly version: string } | null,
  use: (mac: {
    readonly bundle: string;
    readonly applications: string;
    readonly target: string;
    readonly write: (app: string, id: string, version: string) => Effect.Effect<void>;
    readonly versionAt: (app: string) => Effect.Effect<string | null>;
    readonly entries: Effect.Effect<ReadonlyArray<string>>;
  }) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    const root = yield* files.makeTempDirectoryScoped();
    const applications = `${root}/Applications`;
    const target = `${applications}/Fox.app`;
    const bundle = `${root}/Downloads/Fox.app`;
    const write = (app: string, id: string, version: string) =>
      files.makeDirectory(`${app}/Contents`, { recursive: true }).pipe(
        Effect.andThen(
          files.writeFileString(
            `${app}/Contents/Info.plist`,
            `<plist><dict><key>CFBundleIdentifier</key>\n<string>${id}</string>
             <key>CFBundleShortVersionString</key>\n<string>${version}</string></dict></plist>`,
          ),
        ),
        Effect.orDie,
      );
    const versionAt = (app: string) =>
      files.readFileString(`${app}/Contents/Info.plist`).pipe(
        Effect.map((plist) => /String<\/key>\n<string>([^<]+)/.exec(plist)?.[1] ?? null),
        Effect.orElseSucceed(() => null),
      );
    yield* files.makeDirectory(applications);
    yield* write(bundle, FOX, "1.2.0");
    if (installed) yield* write(target, installed.id, installed.version);
    const entries = files.readDirectory(applications).pipe(Effect.orDie);
    return yield* use({ bundle, applications, target, write, versionAt, entries });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.effect("tells what a move would replace", () =>
  Effect.gen(function* () {
    const found = (
      installed: { id: string; version: string } | null,
      processes = (_: string) => "/usr/libexec/something",
    ) =>
      withMac(installed, ({ bundle, applications, target }) =>
        findReplaced({ bundle, applications, processes: processes(target) }),
      );
    expect(yield* found(null)).toBeNull();
    expect(yield* found({ id: FOX, version: "1.1.9" })).toEqual({
      kind: "replaceable",
      version: "1.1.9",
    });
    expect(yield* found({ id: FOX, version: "1.2.0" })).toMatchObject({ kind: "replaceable" });
    expect(yield* found({ id: FOX, version: "1.10.0" })).toMatchObject({ kind: "newer" });
    expect(yield* found({ id: "org.example.fox", version: "0.1.0" })).toMatchObject({
      kind: "other-app",
    });
    expect(yield* found({ id: FOX, version: "unknown" })).toMatchObject({ kind: "other-app" });
    expect(
      yield* found({ id: FOX, version: "1.1.9" }, (target) => `${target}/Contents/MacOS/Fox\n`),
    ).toMatchObject({ kind: "running" });
  }),
);

const older = { kind: "replaceable", version: "1.1.0" } satisfies DesktopReplacedApp;

it.effect("puts the old app in the Trash only after the new one is in place", () =>
  withMac({ id: FOX, version: "1.1.0" }, (mac) =>
    Effect.gen(function* () {
      const trashed: Array<string | null> = [];
      const moved = yield* moveReplacing({
        ...mac,
        replaced: older,
        move: mac.write(mac.target, FOX, "1.2.0").pipe(Effect.as(true)),
        trash: (app) =>
          Effect.gen(function* () {
            expect(yield* mac.versionAt(mac.target)).toBe("1.2.0");
            trashed.push(yield* mac.versionAt(app));
            const files = yield* FileSystem.FileSystem;
            yield* files.remove(app, { recursive: true });
          }),
      });
      expect(moved).toBe(true);
      expect(trashed).toEqual(["1.1.0"]);
      expect(yield* mac.entries).toEqual(["Fox.app"]);
    }),
  ),
);

it.effect("puts the old app back when the move fails halfway", () =>
  Effect.gen(function* () {
    for (const failure of ["disk full", "refused"]) {
      yield* withMac({ id: FOX, version: "1.1.0" }, (mac) =>
        Effect.gen(function* () {
          const trashed: Array<string> = [];
          yield* moveReplacing({
            ...mac,
            replaced: older,
            move:
              failure === "refused"
                ? Effect.succeed(false)
                : mac.write(mac.target, FOX, "half").pipe(Effect.andThen(Effect.fail(failure))),
            trash: (app) => Effect.sync(() => void trashed.push(app)),
          }).pipe(Effect.exit);
          expect(yield* mac.versionAt(mac.target)).toBe("1.1.0");
          expect(yield* mac.versionAt(mac.bundle)).toBe("1.2.0");
          expect(yield* mac.entries).toEqual(["Fox.app"]);
          expect(trashed).toEqual([]);
        }),
      );
    }
  }),
);

it.effect("keeps both when another program takes the place during the move", () =>
  withMac({ id: FOX, version: "1.1.0" }, (mac) =>
    Effect.gen(function* () {
      const moved = yield* moveReplacing({
        ...mac,
        replaced: older,
        move: mac.write(mac.target, "org.example.fox", "5.0.0").pipe(Effect.as(false)),
        trash: () => Effect.die("nothing may be trashed"),
      });
      expect(moved).toBe(false);
      expect(yield* mac.versionAt(mac.target)).toBe("5.0.0");
      expect(yield* mac.versionAt(`${mac.applications}/Fox 1.1.0.app`)).toBe("1.1.0");
      expect(yield* mac.entries).toHaveLength(2);
    }),
  ),
);

it.effect("never touches another app, a newer Fox or one that runs", () =>
  Effect.gen(function* () {
    for (const kind of ["other-app", "newer", "running"] as const) {
      yield* withMac({ id: "org.example.fox", version: "9.0.0" }, (mac) =>
        Effect.gen(function* () {
          const calls: Array<string> = [];
          const moved = yield* moveReplacing({
            ...mac,
            replaced: { kind, version: "9.0.0" },
            move: Effect.sync(() => calls.push("move") > 0),
            trash: () => Effect.sync(() => void calls.push("trash")),
          });
          expect(moved).toBe(false);
          expect(calls).toEqual([]);
          expect(yield* mac.versionAt(mac.target)).toBe("9.0.0");
        }),
      );
    }
  }),
);
