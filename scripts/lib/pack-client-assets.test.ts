import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { unpackAsset } from "@t3tools/shared/packedAsset";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { packClientAssets } from "./pack-client-assets.ts";

it.layer(NodeServices.layer)("packClientAssets", (it) => {
  it.effect("keeps one packed copy of each large file and leaves pages and fonts alone", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const client = yield* fs.makeTempDirectoryScoped();
      const large = "export const value = 1;\n".repeat(200);
      yield* fs.makeDirectory(path.join(client, "assets/pdfjs"), { recursive: true });
      yield* fs.makeDirectory(path.join(client, ".vite"));
      for (const name of [
        "index.html",
        ".vite/manifest.json",
        "assets/app.js",
        "assets/pdfjs/decoder.wasm",
        "assets/font.ttf.zst",
      ]) {
        yield* fs.writeFileString(path.join(client, name), large);
      }
      yield* fs.writeFileString(path.join(client, "assets/small.js"), "1");

      yield* packClientAssets(client);

      const files = (yield* fs.readDirectory(client, { recursive: true })).filter((name) =>
        /\.\w+$/.test(path.basename(name).slice(1)),
      );
      assert.deepStrictEqual(files.map((name) => name.split(path.sep).join("/")).sort(), [
        ".vite/manifest.json",
        "assets/app.js.gz",
        "assets/font.ttf.zst",
        "assets/pdfjs/decoder.wasm.gz",
        "assets/small.js",
        "index.html",
      ]);
      const packed = yield* fs.readFile(path.join(client, "assets/app.js.gz"));
      assert.equal(new TextDecoder().decode(yield* unpackAsset(packed)), large);
    }).pipe(Effect.scoped),
  );
});
