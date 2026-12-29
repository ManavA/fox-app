import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import type { ProviderAdapterRuntimePolicy } from "./ProviderAdapter.ts";

/** Folders of Fox whose children each belong to one agent. */
const AGENT_FOLDERS = ["worktrees", "scratch"];

export const FOX_FILES_READ_ONLY = {
  title: "Read-only in this folder",
  message:
    "Fox keeps its own files in this folder, so the agent can only read here. Open another folder as the project, or choose Full access.",
};

/**
 * Tells whether an agent may write in some folders and still not in Fox's files. `guardsInside`
 * says that its sandbox can protect a folder inside one that is writable.
 */
export const foxFilesGuard = Effect.fn("foxFilesGuard")(function* (base: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const real = (folder: string) =>
    fs.realPath(folder).pipe(Effect.orElseSucceed(() => path.resolve(folder)));
  const isWithin = (folder: string, root: string) => {
    const relative = path.relative(root, folder);
    return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
  };
  const baseDir = yield* real(base);

  /** Links on the way to Fox's files. Who can replace one decides where Fox looks next time. */
  const links: string[] = [];
  for (let entry = path.resolve(base); path.dirname(entry) !== entry; entry = path.dirname(entry)) {
    const place = path.join(yield* real(path.dirname(entry)), path.basename(entry));
    if ((yield* real(entry)) !== place) links.push(place);
  }

  const canWriteIn = Effect.fnUntraced(function* (
    folders: ReadonlyArray<string>,
    guardsInside: boolean,
  ) {
    for (const folder of folders) {
      const root = yield* real(folder);
      if (isWithin(root, baseDir)) {
        const inside = path.relative(baseDir, root).split(path.sep);
        if (!AGENT_FOLDERS.includes(inside[0]!) || inside.length < 2) return false;
      }
      // One level only: a command could rename a folder on the way.
      if (isWithin(baseDir, root) && !(guardsInside && path.dirname(baseDir) === root)) {
        return false;
      }
      if (links.some((link) => isWithin(link, root))) return false;
    }
    return true;
  });
  return { baseDir, real, isWithin, canWriteIn };
});

/** Whether an agent below Full access may only read, as its own sandbox can't leave out a folder. */
export const mustOnlyRead = Effect.fn("mustOnlyRead")(function* (
  baseDir: string,
  { runtimeMode, sandboxPolicy, cwd, workspace }: ProviderAdapterRuntimePolicy,
) {
  if (runtimeMode === "full-access" || sandboxPolicy !== undefined) return false;
  const { canWriteIn } = yield* foxFilesGuard(baseDir);
  return !(yield* canWriteIn([cwd ?? process.cwd(), ...(workspace?.extraRoots ?? [])], false));
});
