import type { DisconnectedFolder } from "@t3tools/contracts/filesystem";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

const DRIVE_ROOT =
  /^(?:\/Volumes\/([^/]+)|\/(?:run\/)?media\/[^/]+\/([^/]+)|\/mnt\/([^/]+)|([A-Za-z]:)[\\/])/;

/** The external drive that a path is on, going by the usual places where systems attach drives. */
export function driveOfPath(path: string): { readonly name: string; readonly root: string } | null {
  const match = DRIVE_ROOT.exec(path);
  const name = match?.slice(1).find((group) => group !== undefined);
  return match === null || name === undefined ? null : { name, root: match[0] };
}

/**
 * The missing folder behind `path`, when `path` or a folder above it is a link that leads nowhere,
 * or is on a drive that is not attached. Undefined for a folder that exists or was never made.
 */
export const findDisconnectedFolder = Effect.fn("findDisconnectedFolder")(function* (
  path: string,
): Effect.fn.Return<DisconnectedFolder | undefined, never, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const exists = (file: string) => fs.exists(file).pipe(Effect.orElseSucceed(() => true));
  const missingDrive = Effect.fnUntraced(function* (file: string) {
    const drive = driveOfPath(file);
    return drive !== null && !(yield* exists(drive.root)) ? drive.name : null;
  });

  let current = path;
  let linked = false;
  while (!(yield* exists(current))) {
    const target = yield* fs.readLink(current).pipe(Effect.orElseSucceed(() => undefined));
    if (target !== undefined) {
      linked = true;
      current = paths.resolve(paths.dirname(current), target);
      continue;
    }
    const drive = yield* missingDrive(current);
    if (linked || drive !== null) return { folder: current, drive };
    const parent = paths.dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
  return undefined;
});

const DRIVE_LINE = "Missing drive: ";
const FOLDER_LINE = "Missing folder: ";

/** Lines that the server prints and the desktop app reads back with `parseDisconnectedFolder`. */
export const formatDisconnectedFolder = ({ folder, drive }: DisconnectedFolder): string =>
  `${drive === null ? "" : `${DRIVE_LINE}${drive}\n`}${FOLDER_LINE}${folder}`;

export function parseDisconnectedFolder(output: string): DisconnectedFolder | undefined {
  const start = output.lastIndexOf(FOLDER_LINE);
  if (start === -1) return undefined;
  const folder = output.slice(start + FOLDER_LINE.length).split(/\r?\n/, 1)[0]!;
  const above = output.slice(0, start).trimEnd().split(/\r?\n/).at(-1)!;
  const drive = above.indexOf(DRIVE_LINE);
  return { folder, drive: drive === -1 ? null : above.slice(drive + DRIVE_LINE.length) };
}
