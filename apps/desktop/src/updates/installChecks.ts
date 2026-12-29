// oxlint-disable effecttsgo/node-builtin-import -- Hashes a large archive piece by piece.
import * as NodeCrypto from "node:crypto";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { appBundlePath } from "../computerControl/ComputerSetup.ts";

/** Whether macOS lets the updater put a new Fox in the place of the running one. */
export const canReplaceMacApp = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const bundle = appBundlePath(yield* HostProcess.ExecutablePath);
  if (bundle === undefined) return true;
  if (bundle.includes("/AppTranslocation/")) return false;
  // Without write access there, macOS asks for an administrator.
  if (bundle.startsWith("/Applications/")) return true;
  return yield* Effect.forEach([bundle, path.dirname(bundle)], (place) =>
    fileSystem.access(place, { writable: true }),
  ).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );
});

export const sha512Of = Effect.fn("desktop.updates.sha512Of")(function* (file: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const hash = NodeCrypto.createHash("sha512");
  yield* fileSystem
    .stream(file)
    .pipe(Stream.runForEach((chunk) => Effect.sync(() => hash.update(chunk))));
  return hash.digest("base64");
});

/** The version of the Fox inside a macOS update archive, or undefined when it has none. */
export const versionInMacArchive = Effect.fn("desktop.updates.versionInMacArchive")(function* (
  file: string,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const plist = yield* spawner
    .string(
      ChildProcess.make("/usr/bin/unzip", ["-p", file, "Fox.app/Contents/Info.plist"], {
        stdin: "ignore",
        stderr: "ignore",
      }),
    )
    .pipe(Effect.orElseSucceed(() => ""));
  return /<key>FoxReleaseVersion<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1];
});
