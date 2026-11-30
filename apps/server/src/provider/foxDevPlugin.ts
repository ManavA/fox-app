import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { foxDevPluginFiles } from "./foxDevPluginFiles.ts";

export const resolveFoxDevPluginPath = Effect.fn("resolveFoxDevPluginPath")(function* (
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
) {
  if (foxDevPluginFiles === undefined) {
    return yield* path.fromFileUrl(new URL("../../resources/fox-dev", import.meta.url));
  }

  // Claude's separate process needs a real directory, including when the server runs inside ASAR.
  const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-fox-dev-" });
  for (const [file, content] of Object.entries(foxDevPluginFiles)) {
    const target = path.join(root, file);
    yield* fileSystem.makeDirectory(path.dirname(target), { recursive: true });
    yield* fileSystem.writeFile(target, Uint8Array.fromBase64(content));
  }
  return root;
});
