import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { parseUpdateManifest } from "../lib/update-manifest.ts";
import { writeUpdateFiles } from "./update-files.ts";

const PACK = `
import plistlib, sys, zipfile
with zipfile.ZipFile(sys.argv[1], "w") as archive:
    info = {"FoxReleaseVersion": sys.argv[2]}
    if sys.argv[3] == "native":
        info.update(CFBundleExecutable="FoxMac", LSMinimumSystemVersion="14.0")
    archive.writestr("Fox.app/Contents/Info.plist", plistlib.dumps(info))
`;

/** A folder as release-mac.sh leaves it. */
const releaseFolder = Effect.fn(function* (version: string, packed = version, kind = "electron") {
  const fs = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const folder = yield* fs.makeTempDirectoryScoped();
  const name = `${folder}/Fox-${version}-arm64`;
  yield* spawner.exitCode(
    ChildProcess.make("python3", ["-I", "-c", PACK, `${name}.zip`, packed, kind]),
  );
  yield* fs.writeFileString(`${name}.dmg`, "disk image");
  const record = yield* spawner.string(
    ChildProcess.make("bash", [
      new URL("describe-release.sh", import.meta.url).pathname,
      version,
      `${name}.dmg`,
      `${name}.zip`,
    ]),
  );
  yield* fs.writeFileString(`${name}.json`, record);
  return { folder, name };
});

it.layer(NodeServices.layer)("update files", (it) => {
  it.effect.each([
    ["2.0.0-beta.4", "beta-mac.yml"],
    ["2.0.0", "latest-mac.yml"],
  ] as const)("describes %s in %s with a hash and block map for each file", ([version, feed]) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { folder } = yield* releaseFolder(version);
      yield* writeUpdateFiles(folder);

      const manifest = parseUpdateManifest(
        yield* fs.readFileString(`${folder}/${feed}`),
        feed,
        "macOS",
      );
      assert.equal(manifest.version, version);
      const names = [`Fox-${version}-arm64.zip`, `Fox-${version}-arm64.dmg`];
      for (const [index, name] of names.entries()) {
        const contents = yield* fs.readFile(`${folder}/${name}`);
        const hash = yield* Effect.promise(() =>
          crypto.subtle.digest("SHA-512", new Uint8Array(contents)),
        );
        assert.deepEqual(manifest.files[index], {
          url: name,
          size: contents.length,
          sha512: Buffer.from(hash).toString("base64"),
        });
        assert.isTrue(yield* fs.exists(`${folder}/${name}.blockmap`));
      }
    }),
  );

  it.effect("keeps the native release away from macOS 13 installs", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { folder } = yield* releaseFolder("2.0.0-beta.6", "2.0.0-beta.6", "native");
      const file = yield* writeUpdateFiles(folder);
      const manifest = parseUpdateManifest(yield* fs.readFileString(file), file, "macOS");
      assert.equal(manifest.extras.minimumSystemVersion, "23.0.0");
    }),
  );

  it.effect.each(["2.0.0-rc.1", "2.0.0-alpha.1", "2.0.0-beta", "2.0.0-TEST-DO-NOT-PUBLISH"])(
    "refuses %s, which is neither stable nor beta",
    (version) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { folder } = yield* releaseFolder(version);
        const error = yield* writeUpdateFiles(folder).pipe(Effect.flip);
        assert.include(error.message, "neither a stable version nor a beta");
        assert.isFalse((yield* fs.readDirectory(folder)).some((name) => name.endsWith(".yml")));
      }),
  );

  it.effect("refuses files other than those that release-mac.sh finished", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const changed = yield* releaseFolder("2.0.0-beta.4");
      yield* fs.writeFileString(`${changed.name}.dmg`, "other image");
      const renamed = yield* releaseFolder("2.0.0-beta.4", "2.0.0-beta.3");
      const unrecorded = yield* releaseFolder("2.0.0-beta.4");
      yield* fs.remove(`${unrecorded.name}.json`);
      for (const [folder, reason] of [
        [changed.folder, "Fox-2.0.0-beta.4-arm64.dmg is not the file"],
        [renamed.folder, "contains Fox 2.0.0-beta.3"],
        [unrecorded.folder, "Fox-2.0.0-beta.4-arm64.json"],
      ] as const) {
        const error = yield* writeUpdateFiles(folder).pipe(Effect.flip);
        assert.include(error.message, reason);
        assert.isFalse(yield* fs.exists(`${folder}/beta-mac.yml`));
      }
    }),
  );
});
