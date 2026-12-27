import * as Effect from "effect/Effect";

import { FreeDiskBytes } from "../assets/AttachmentUpload.ts";

/** Free space on the disk of the database, or null where the file system does not report it. */
export const freeBytesForImports = Effect.fn("importSpace.freeBytesForImports")(function* (
  stateDir: string,
) {
  const readFreeDiskBytes = yield* FreeDiskBytes;
  const freeBytes = yield* readFreeDiskBytes(stateDir);
  return Number.isFinite(freeBytes) ? Math.max(0, Math.floor(freeBytes)) : null;
});
