import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { parseUpdateManifest } from "../lib/update-manifest.ts";
import { writeUpdateFiles } from "./update-files.ts";

it.layer(NodeServices.layer)("update files", (it) => {
  it.effect.each([
    ["2.0.0-beta.4", "beta-mac.yml"],
    ["2.0.0", "latest-mac.yml"],
  ] as const)("describes %s in %s with a hash and block map for each file", ([version, feed]) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const folder = yield* fs.makeTempDirectoryScoped();
      const missing = yield* writeUpdateFiles(folder).pipe(Effect.flip);
      assert.include(missing.message, "Fox-<version>-arm64.zip");

      const names = [`Fox-${version}-arm64.zip`, `Fox-${version}-arm64.dmg`];
      for (const name of names) yield* fs.writeFileString(`${folder}/${name}`, name);
      yield* writeUpdateFiles(folder);

      const manifest = parseUpdateManifest(
        yield* fs.readFileString(`${folder}/${feed}`),
        feed,
        "macOS",
      );
      assert.equal(manifest.version, version);
      for (const [index, name] of names.entries()) {
        const hash = yield* Effect.promise(() =>
          crypto.subtle.digest("SHA-512", new TextEncoder().encode(name)),
        );
        assert.deepEqual(manifest.files[index], {
          url: name,
          size: name.length,
          sha512: Buffer.from(hash).toString("base64"),
        });
        assert.isTrue(yield* fs.exists(`${folder}/${name}.blockmap`));
      }
    }),
  );
});
