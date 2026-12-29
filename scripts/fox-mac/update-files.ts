// Writes what an installed Fox needs to update itself, beside the archive from release-mac.sh:
// node scripts/fox-mac/update-files.ts <folder with Fox-<version>-arm64.zip and .dmg>
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeModule from "node:module";
import { isBetaVersion } from "@t3tools/shared/cliRelease";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { serializeUpdateManifest } from "../lib/update-manifest.ts";

// electron-builder's own block maps, which electron-updater reads.
const desktopRequire = NodeModule.createRequire(
  new URL("../../apps/desktop/package.json", import.meta.url),
);
const { buildBlockMap } = NodeModule.createRequire(desktopRequire.resolve("electron-builder"))(
  "app-builder-lib/out/targets/blockmap/blockmap.js",
) as {
  buildBlockMap: (
    file: string,
    compression: "gzip",
    output: string,
  ) => Promise<{ readonly size: number; readonly sha512: string }>;
};

class UpdateFilesError extends Schema.TaggedError<UpdateFilesError>()("UpdateFilesError", {
  reason: Schema.String,
}) {
  override get message() {
    return this.reason;
  }
}

export const writeUpdateFiles = Effect.fn("writeUpdateFiles")(function* (folder: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const archives = (yield* fs.readDirectory(folder)).filter((name) =>
    /^Fox-.+-arm64\.zip$/.test(name),
  );
  const [archive] = archives;
  if (archive === undefined || archives.length > 1) {
    return yield* new UpdateFilesError({
      reason: `${folder} must hold one Fox-<version>-arm64.zip.`,
    });
  }
  const version = archive.slice("Fox-".length, -"-arm64.zip".length);
  const files = [];
  for (const url of [archive, `Fox-${version}-arm64.dmg`]) {
    const file = path.join(folder, url);
    if (!(yield* fs.exists(file))) {
      return yield* new UpdateFilesError({ reason: `${url} is missing.` });
    }
    const { size, sha512 } = yield* Effect.tryPromise({
      try: () => buildBlockMap(file, "gzip", `${file}.blockmap`),
      catch: (cause) => new UpdateFilesError({ reason: `${url}: ${String(cause)}` }),
    });
    files.push({ url, size, sha512 });
  }
  const feed = path.join(folder, `${isBetaVersion(version) ? "beta" : "latest"}-mac.yml`);
  yield* fs.writeFileString(
    feed,
    serializeUpdateManifest(
      {
        version,
        files,
        releaseDate: DateTime.formatIso(yield* DateTime.now),
        extras: {},
      },
      { platformLabel: "macOS" },
    ),
  );
  return feed;
});

if (import.meta.main) {
  writeUpdateFiles(process.argv[2] ?? ".").pipe(
    Effect.flatMap((feed) => Effect.logInfo(`Wrote ${feed} and the block maps.`)),
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
