import type { DesktopReplacedApp } from "@t3tools/contracts/computerControl";
import { compareSemverVersions, parseSemver } from "@t3tools/shared/semver";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

/** An app whose Info.plist cannot be read counts as another app, which Fox never touches. */
const readIdentity = Effect.fnUntraced(function* (app: string) {
  const files = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const plist = yield* files
    .readFileString(path.join(app, "Contents", "Info.plist"))
    .pipe(Effect.orElseSucceed(() => ""));
  const value = (key: string) =>
    new RegExp(`<key>${key}</key>\\s*<string>([^<]+)</string>`).exec(plist)?.[1]?.trim() ?? null;
  return { id: value("CFBundleIdentifier"), version: value("CFBundleShortVersionString") };
});

/** What a move of `bundle` would replace in `applications`, or null. */
export const findReplaced = Effect.fn("desktop.moveToApplications.findReplaced")(function* (input: {
  readonly bundle: string;
  readonly applications: string;
  /** The programs that run now, one path a line. */
  readonly processes: string;
}) {
  const files = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const target = path.join(input.applications, path.basename(input.bundle));
  if (!(yield* files.exists(target))) return null;
  const [own, found] = yield* Effect.all([readIdentity(input.bundle), readIdentity(target)]);
  const { version } = found;
  const kind = (): DesktopReplacedApp["kind"] => {
    if (own.id === null || found.id !== own.id) return "other-app";
    if (own.version === null || version === null) return "other-app";
    if (parseSemver(own.version) === null || parseSemver(version) === null) return "other-app";
    if (compareSemverVersions(version, own.version) > 0) return "newer";
    const inTarget = (line: string) => line.trim().startsWith(`${target}/`);
    return input.processes.split("\n").some(inTarget) ? "running" : "replaceable";
  };
  return { kind: kind(), version } satisfies DesktopReplacedApp;
});

export const isSameReplaced = (left: DesktopReplacedApp | null, right: DesktopReplacedApp | null) =>
  left?.kind === right?.kind && left?.version === right?.version;

/**
 * Electron trashes the old app before it copies the new one, so a failed copy would leave none.
 * Here the old one waits in a folder beside it and goes to the Trash only after the move.
 */
export const moveReplacing = Effect.fn("desktop.moveToApplications.move")(function* <
  E1,
  R1,
  E2,
  R2,
>(input: {
  readonly bundle: string;
  readonly applications: string;
  readonly replaced: DesktopReplacedApp | null;
  /** Resolves to false when something took the place meanwhile; that is left alone. */
  readonly move: Effect.Effect<boolean, E1, R1>;
  readonly trash: (path: string) => Effect.Effect<void, E2, R2>;
}) {
  const { replaced } = input;
  if (replaced === null) return yield* input.move;
  if (replaced.kind !== "replaceable") return false;
  const files = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const name = path.basename(input.bundle);
  const target = path.join(input.applications, name);
  const folder = yield* files.makeTempDirectory({
    directory: input.applications,
    prefix: ".fox-before-move-",
  });
  const old = path.join(folder, name);
  const removeFolder = files.remove(folder).pipe(Effect.ignore);
  yield* files.rename(target, old).pipe(Effect.onError(() => removeFolder));

  const putBack = Effect.gen(function* () {
    // The place was empty, so what is there now is the copy that failed.
    if (yield* files.exists(target)) {
      yield* files.rename(target, path.join(folder, "incomplete.app"));
    }
    yield* files.rename(old, target);
    yield* files.remove(folder, { recursive: true });
  });
  if (!(yield* input.move.pipe(Effect.onError(() => putBack.pipe(Effect.orDie))))) {
    // Another program may have put an app there meanwhile. It stays, and the old Fox goes beside it.
    const place = (yield* files.exists(target))
      ? path.join(input.applications, `Fox ${replaced.version ?? "old"}.app`)
      : target;
    yield* files.rename(old, place);
    yield* removeFolder;
    return false;
  }
  yield* input.trash(old).pipe(
    Effect.andThen(removeFolder),
    Effect.catch((cause) =>
      Effect.logWarning("Could not move the replaced app to the Trash", { old, cause }),
    ),
  );
  return true;
}, Effect.uninterruptible);
