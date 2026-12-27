import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

/** Packs that steer the whole way of working, as Fox skills do. Two of them give two sets of orders. */
const SKILL_PACKS = ["superpowers", "mattpocock-skills", "agent-skills"] as const;

/** The pack that a plugin, such as `superpowers@some-marketplace`, belongs to. */
export const skillPackName = (plugin: string): string | undefined =>
  SKILL_PACKS.find((pack) => plugin === pack || plugin.startsWith(`${pack}@`));

/** Looks for packs, and for a person's own fox-dev, in folders that hold one folder per skill. */
export const inspectSkillFolders = Effect.fn("inspectSkillFolders")(function* (
  folders: ReadonlyArray<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const names = new Set(
    (yield* Effect.forEach(folders, (folder) =>
      fs.readDirectory(folder).pipe(Effect.orElseSucceed(() => [])),
    )).flat(),
  );
  const besideNotice = yield* Effect.forEach(folders, (folder) =>
    fs
      .exists(path.join(path.dirname(folder), "fox-dev-NOTICE.md"))
      .pipe(Effect.orElseSucceed(() => false)),
  );
  return {
    foxDev:
      names.has("fox-dev") || names.has("fox-dev-build") || besideNotice.some((found) => found),
    // Superpowers' entry skill, for a copy without the pack's folder.
    skillPack: names.has("using-superpowers")
      ? "superpowers"
      : SKILL_PACKS.find((pack) => names.has(pack)),
  };
});
