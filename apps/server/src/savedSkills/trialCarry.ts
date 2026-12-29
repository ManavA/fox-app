import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

/**
 * Copies plain files between two checkouts and removes those that are gone. It never follows a link,
 * so nothing leaves the checkout, and answers whether every file was plain.
 */
export const makeCarry = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return Effect.fn("SkillImprovement.carry")(function* (
    from: string,
    to: string,
    files: readonly string[],
  ) {
    let plain = true;
    for (const file of files) {
      const source = path.join(from, file);
      const target = path.join(to, file);
      const parent = path.dirname(target);
      yield* fs.makeDirectory(parent, { recursive: true });
      if ((yield* fs.realPath(parent)) !== parent) {
        plain = false;
        continue;
      }
      yield* fs.remove(target, { force: true });
      const real = yield* fs.realPath(source).pipe(Effect.orElseSucceed(() => undefined));
      if (real === undefined) continue;
      if (real !== source || (yield* fs.stat(source)).type !== "File") plain = false;
      else yield* fs.copyFile(source, target);
    }
    return plain;
  });
});
