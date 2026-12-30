// Writes what an installed Fox needs to update itself, beside the files from release-mac.sh:
// node scripts/fox-mac/update-files.ts <folder with Fox-<version>-arm64.zip, .dmg and .json>
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeModule from "node:module";
import { parseSemver } from "@t3tools/shared/semver";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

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

const decodeRelease = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      version: Schema.String,
      files: Schema.Array(
        Schema.Struct({ name: Schema.String, size: Schema.Number, sha512: Schema.String }),
      ),
    }),
  ),
);

const READ_BUNDLE = `
import plistlib, sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as archive:
    info = plistlib.loads(archive.read("Fox.app/Contents/Info.plist"))
    print(info["FoxReleaseVersion"])
    print(info.get("CFBundleExecutable", "Fox"))
    print(info.get("LSMinimumSystemVersion", ""))
`;

/** The feed that a version belongs in, or undefined for one that must not be released. */
const feedOf = (version: string) => {
  const prerelease = parseSemver(version)?.prerelease;
  if (prerelease?.length === 0) return "latest-mac.yml";
  return /^\d+\.\d+\.\d+-beta\.\d+$/.test(version) ? "beta-mac.yml" : undefined;
};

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
  const feedName = feedOf(version);
  if (feedName === undefined) {
    return yield* new UpdateFilesError({
      reason: `${version} is neither a stable version nor a beta.`,
    });
  }
  const record = `Fox-${version}-arm64.json`;
  const release = yield* fs.readFileString(path.join(folder, record)).pipe(
    Effect.flatMap(decodeRelease),
    Effect.mapError(
      (cause) =>
        new UpdateFilesError({ reason: `${record} from release-mac.sh: ${String(cause)}` }),
    ),
  );
  if (release.version !== version) {
    return yield* new UpdateFilesError({ reason: `${record} is for ${release.version}.` });
  }
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const [packed, executable, minimum] = (yield* spawner.string(
    ChildProcess.make("python3", ["-I", "-c", READ_BUNDLE, path.join(folder, archive)]),
  ))
    .trim()
    .split("\n");
  if (packed !== version) {
    return yield* new UpdateFilesError({
      reason: `${archive} contains Fox ${packed || "without a version"}.`,
    });
  }
  if (executable === "FoxMac" && minimum !== "14.0") {
    return yield* new UpdateFilesError({
      reason: "Update the Darwin minimum in the feed to match this app’s macOS requirement.",
    });
  }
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
    const signed = release.files.find(({ name }) => name === url);
    if (signed?.size !== size || signed.sha512 !== sha512) {
      return yield* new UpdateFilesError({
        reason: `${url} is not the file that release-mac.sh finished.`,
      });
    }
    files.push({ url, size, sha512 });
  }
  const feed = path.join(folder, feedName);
  yield* fs.writeFileString(
    feed,
    serializeUpdateManifest(
      {
        version,
        files,
        releaseDate: DateTime.formatIso(yield* DateTime.now),
        // Beta 5’s updater compares Darwin kernel versions, not macOS marketing versions.
        extras: executable === "FoxMac" ? { minimumSystemVersion: "23.0.0" } : {},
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
