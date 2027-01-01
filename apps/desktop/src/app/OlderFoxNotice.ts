import type { DesktopOlderFoxNotice } from "@t3tools/contracts/ipc";
import { DATABASE_USE_FILE, parseDatabaseUse } from "@t3tools/shared/databaseUse";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Stream from "effect/Stream";
import { msg } from "gt-i18n";

import * as ElectronShell from "../electron/ElectronShell.ts";
import { m } from "../i18n/messages.ts";
import * as MacPermissions from "../permissions/MacPermissions.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopState from "./DesktopState.ts";
import { findOtherCopies } from "./OtherFox.ts";

const MAX_SHOWN = 3;
const TOLD_FILE = "older-fox-told.json";
const Told = Schema.Struct({ places: Schema.Array(Schema.String), migrationHead: Schema.Int });
const encodeTold = Schema.encodeSync(Schema.fromJsonString(Told));
const decodeTold = Schema.decodeUnknownOption(Schema.fromJsonString(Told));

/** Where older copies are that lost the chats with this version's change of the database. */
export const findOlderCopies = Effect.fn("desktop.olderFox.find")(function* () {
  const { stateDir, appVersion, platform, path } = yield* DesktopEnvironment.DesktopEnvironment;
  const fileSystem = yield* FileSystem.FileSystem;
  const read = (name: string) =>
    fileSystem
      .readFileString(path.join(stateDir, name))
      .pipe(Effect.orElseSucceed(() => undefined));
  const use = parseDatabaseUse(yield* read(DATABASE_USE_FILE));
  const { last } = use;
  if (last?.version !== appVersion || last.upgradedFrom === undefined) return undefined;
  const told = Option.getOrUndefined(decodeTold(yield* read(TOLD_FILE)));
  if (told?.migrationHead === last.migrationHead) return undefined;
  const noted = use.others.filter(({ migrationHead }) => migrationHead < last.migrationHead);
  const places =
    platform === "darwin"
      ? (yield* findOtherCopies(noted.map(({ app }) => app)))
          .filter(({ version }) => compareSemverVersions(version, appVersion) < 0)
          .map((copy) => copy.path)
      : yield* Effect.filter(
          noted
            .filter(({ version }) => compareSemverVersions(version, appVersion) < 0)
            .filter(({ app }) => app !== last.app),
          // A file that changed since then can be a newer Fox by now.
          ({ app, openedAt }) =>
            fileSystem.stat(app).pipe(
              Effect.map(
                ({ type, mtime }) =>
                  type === "File" &&
                  Option.exists(mtime, (time) => time.getTime() <= Date.parse(openedAt)),
              ),
              Effect.orElseSucceed(() => false),
            ),
        ).pipe(Effect.map((found) => found.map(({ app }) => app)));
  const before = new Set(told?.places);
  return {
    places: places.filter((place) => !before.has(place)),
    markTold: fileSystem
      .writeFileString(
        path.join(stateDir, TOLD_FILE),
        `${encodeTold({
          places: [...new Set([...before, ...places])].slice(-32),
          migrationHead: last.migrationHead,
        })}\n`,
        { mode: 0o600 },
      )
      .pipe(Effect.ignore({ log: true })),
  };
});

const showLabel = (platform: NodeJS.Platform) =>
  platform === "darwin"
    ? m(msg("Show in Finder"))
    : platform === "win32"
      ? m(msg("Show in File Explorer"))
      : m(msg("Show in Files"));

export const readNotice = Effect.fn("desktop.olderFox.read")(function* () {
  const { olderFoxNotice } = yield* DesktopState.DesktopState;
  const { platform } = yield* DesktopEnvironment.DesktopEnvironment;
  if (platform === "darwin" && (yield* (yield* MacPermissions.MacPermissions).isCardOpen)) {
    return { status: "pending" } satisfies DesktopOlderFoxNotice;
  }
  const notice = yield* Ref.get(olderFoxNotice);
  if (notice.status !== "available")
    return { status: notice.status } satisfies DesktopOlderFoxNotice;
  const place = notice.places[0]!;
  const single = notice.places.length === 1;
  return {
    status: "ready",
    title: single
      ? m(msg`An older Fox is still at ${{ place }}.`)
      : m(msg("Older copies of Fox are still on this computer.")),
    description: single
      ? m(msg("It cannot open your chats any more."))
      : m(msg("They cannot open your chats any more.")),
    actionLabel: showLabel(platform),
  } satisfies DesktopOlderFoxNotice;
});

export const markNoticeShown = Effect.fn("desktop.olderFox.markShown")(function* () {
  const { olderFoxNotice } = yield* DesktopState.DesktopState;
  const notice = yield* Ref.getAndUpdate(olderFoxNotice, (current) =>
    current.status === "available" ? { status: "done" as const, places: current.places } : current,
  );
  if (notice.status === "available") yield* notice.markTold;
});

export const revealCopies = Effect.fn("desktop.olderFox.reveal")(function* () {
  const { olderFoxNotice } = yield* DesktopState.DesktopState;
  const notice = yield* Ref.get(olderFoxNotice);
  if (notice.status !== "done") return;
  const shell = yield* ElectronShell.ElectronShell;
  yield* Effect.forEach(notice.places, shell.showItemInFolder, { discard: true });
});

/** Tells the person once, after a start that changed the database, about copies that lost it. */
export const listen = Effect.gen(function* () {
  const { primaryBackendStartup, olderFoxNotice } = yield* DesktopState.DesktopState;
  const detect = Effect.gen(function* () {
    const found = yield* findOlderCopies();
    const places = found?.places.slice(0, MAX_SHOWN) ?? [];
    if (found === undefined || places.length === 0) {
      if (found !== undefined) yield* found.markTold;
      yield* Ref.set(olderFoxNotice, { status: "done", places: [] });
      return;
    }
    yield* Ref.set(olderFoxNotice, { status: "available", places, markTold: found.markTold });
  });
  yield* SubscriptionRef.changes(primaryBackendStartup).pipe(
    Stream.filter(({ _tag }) => _tag === "Ready"),
    Stream.take(1),
    // The server writes its note just after it is ready, and the first window comes first.
    Stream.runForEach(() => Effect.sleep("10 seconds").pipe(Effect.andThen(detect))),
    Effect.ignoreCause({ log: true }),
    Effect.forkScoped,
  );
});
