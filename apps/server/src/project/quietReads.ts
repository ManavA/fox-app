import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";

/** The links that one quiet read has followed, or null when a person asked for the read. */
export const QuietReads = Context.Reference<Map<string, string | null> | null>(
  "t3/project/quietReads/QuietReads",
  { defaultValue: () => null },
);

const MAX_LINKS = 40;

/** macOS asks the person before a program may read these places. */
export const isGuardedByMacOS = (target: string, homes: ReadonlyArray<string>) => {
  const fold = (value: string) =>
    value
      .normalize("NFC")
      .toLowerCase()
      .replace(/^\/system\/volumes\/data(?=\/)/, "");
  const folded = fold(target);
  return [
    "/volumes",
    "/network",
    "/net",
    ...homes.flatMap((home) =>
      ["desktop", "documents", "downloads", "library/mobile documents", "library/cloudstorage"].map(
        (folder) => `${fold(home)}/${folder}`,
      ),
    ),
  ].some((root) => folded === root || folded.startsWith(`${root}/`));
};

/**
 * During a quiet read, every path in a guarded place looks as if it could not be read.
 * Links are followed one part at a time, so nothing behind a guarded part is touched.
 */
export const makeQuietFileSystem = (input: {
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly homes: ReadonlyArray<string>;
  readonly isMac: boolean;
}) => {
  const { fileSystem, homes, isMac, path } = input;

  const isWithheld = Effect.fnUntraced(function* (target: string) {
    const links = yield* QuietReads;
    if (links === null || !isMac) return false;
    const parts = path.resolve(target).split("/").filter(Boolean);
    let current = "/";
    let followed = 0;
    while (parts.length > 0) {
      const next = path.join(current, parts.shift()!);
      if (isGuardedByMacOS(next, homes)) return true;
      let link = links.get(next);
      if (link === undefined) {
        link = Option.getOrNull(yield* fileSystem.readLink(next).pipe(Effect.option));
        links.set(next, link);
      }
      if (link === null) {
        current = next;
        continue;
      }
      followed += 1;
      if (followed > MAX_LINKS) return true;
      parts.unshift(...path.resolve(current, link).split("/").filter(Boolean));
      current = "/";
    }
    return false;
  });

  const check = (method: string, target: string) =>
    Effect.flatMap(isWithheld(target), (withheld) =>
      withheld
        ? Effect.fail(
            PlatformError.systemError({
              _tag: "PermissionDenied",
              module: "FileSystem",
              method,
              pathOrDescriptor: target,
            }),
          )
        : Effect.void,
    );
  const guarded =
    <Rest extends ReadonlyArray<unknown>, A, R>(
      method: string,
      read: (target: string, ...rest: Rest) => Effect.Effect<A, PlatformError.PlatformError, R>,
    ) =>
    (target: string, ...rest: Rest) =>
      Effect.flatMap(check(method, target), () => read(target, ...rest));

  return {
    isWithheld,
    fileSystem: FileSystem.make({
      ...fileSystem,
      access: guarded("access", fileSystem.access),
      open: guarded("open", fileSystem.open),
      readDirectory: guarded("readDirectory", fileSystem.readDirectory),
      readDirectoryEntries: guarded("readDirectoryEntries", fileSystem.readDirectoryEntries),
      readFile: guarded("readFile", fileSystem.readFile),
      readLink: guarded("readLink", fileSystem.readLink),
      realPath: guarded("realPath", fileSystem.realPath),
      stat: guarded("stat", fileSystem.stat),
    }),
  };
};
