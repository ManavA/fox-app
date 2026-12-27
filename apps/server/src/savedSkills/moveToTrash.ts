import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ProcessRunner from "../processRunner.ts";

export class TrashError extends Schema.TaggedError<TrashError>()("TrashError", {
  detail: Schema.String,
}) {}

/** The trash is often on another disk, where a rename fails. */
const move = Effect.fnUntraced(function* (from: string, to: string) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs
    .rename(from, to)
    .pipe(
      Effect.catch(() =>
        fs
          .copy(from, to, { overwrite: false })
          .pipe(Effect.andThen(fs.remove(from, { recursive: true }))),
      ),
    );
});

/** Moves a folder to the trash of the person who runs the server, so they can put it back. */
export const moveToTrash = Effect.fn("moveToTrash")(function* (folder: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const env = yield* HostProcess.Environment;
  const home = yield* HostProcess.HomeDirectory;
  if (platform === "win32") {
    const runner = yield* ProcessRunner.ProcessRunner;
    const result = yield* runner.run({
      command: "powershell.exe",
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($env:FOX_TRASH_FOLDER, 'OnlyErrorDialogs', 'SendToRecycleBin')",
      ],
      env: { ...env, FOX_TRASH_FOLDER: folder },
      timeout: "30 seconds",
    });
    if (result.code !== 0) return yield* new TrashError({ detail: result.stderr.slice(0, 500) });
    return;
  }
  const now = yield* DateTime.now;
  const trash =
    platform === "darwin"
      ? path.join(home, ".Trash")
      : path.join(env.XDG_DATA_HOME?.trim() || path.join(home, ".local", "share"), "Trash");
  const files = platform === "darwin" ? trash : path.join(trash, "files");
  yield* fs.makeDirectory(files, { recursive: true });
  const wanted = path.basename(folder);
  const name = (yield* fs.exists(path.join(files, wanted)))
    ? `${wanted} ${DateTime.toEpochMillis(now)}`
    : wanted;
  if (platform !== "darwin") {
    // The file manager reads here where to put it back.
    const info = path.join(trash, "info");
    yield* fs.makeDirectory(info, { recursive: true });
    const original = folder.split("/").map(encodeURIComponent).join("/");
    yield* fs.writeFileString(
      path.join(info, `${name}.trashinfo`),
      `[Trash Info]\nPath=${original}\nDeletionDate=${DateTime.formatIso(now).slice(0, 19)}\n`,
    );
  }
  yield* move(folder, path.join(files, name));
});
