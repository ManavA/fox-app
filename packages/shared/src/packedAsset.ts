import * as NodeZlib from "node:zlib";

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/** Desktop builds store a web file as `<name>.gz` only, so readers fall back to that name. */
export const PACKED_ASSET_SUFFIX = ".gz";

export class PackedAssetError extends Schema.TaggedError<PackedAssetError>()("PackedAssetError", {
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return "A packed web file is damaged.";
  }
}

export const packAsset = (bytes: Uint8Array): Uint8Array =>
  NodeZlib.gzipSync(bytes, { level: NodeZlib.constants.Z_BEST_COMPRESSION });

export const unpackAsset = (bytes: Uint8Array): Effect.Effect<Uint8Array, PackedAssetError> =>
  Effect.callback((resume) => {
    NodeZlib.gunzip(bytes, (cause, unpacked) =>
      resume(cause ? Effect.fail(new PackedAssetError({ cause })) : Effect.succeed(unpacked)),
    );
  });
