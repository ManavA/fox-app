import { PACKED_ASSET_SUFFIX, packAsset } from "@t3tools/shared/packedAsset";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

const PACKED_NAME = /^(?:assets\/.+\.(?:js|mjs|css|json|wasm|glb)|third-party-licenses\.json)$/;
const MIN_BYTES = 1024;

/** Replaces the large text and program files of a staged web client with gzip copies. */
export const packClientAssets = Effect.fn("packClientAssets")(function* (clientDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let before = 0;
  let after = 0;
  for (const name of yield* fs.readDirectory(clientDir, { recursive: true })) {
    if (!PACKED_NAME.test(name.split(path.sep).join("/"))) continue;
    const file = path.join(clientDir, name);
    const bytes = yield* fs.readFile(file);
    if (bytes.byteLength < MIN_BYTES) continue;
    const packed = packAsset(bytes);
    if (packed.byteLength >= bytes.byteLength) continue;
    yield* fs.writeFile(`${file}${PACKED_ASSET_SUFFIX}`, packed);
    yield* fs.remove(file);
    before += bytes.byteLength;
    after += packed.byteLength;
  }
  return { before, after };
});
