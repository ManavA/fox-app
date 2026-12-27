import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { foxDevPluginFiles } from "../provider/foxDevPluginFiles.ts";

/** For agents whose skill names allow no colon. */
const withPlainNames = (text: string, folder: string, isSkill: boolean) =>
  (isSkill ? text.replace(/^name: .*$/mu, `name: fox-dev-${folder}`) : text).replaceAll(
    /\bfox-dev:(?=[a-z])/gu,
    "fox-dev-",
  );

const bundledFiles = Effect.fn("foxSkills.bundledFiles")(function* () {
  if (foxDevPluginFiles !== undefined) {
    return Object.entries(foxDevPluginFiles).map(
      ([file, content]) => [file, Uint8Array.fromBase64(content)] as const,
    );
  }
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* path.fromFileUrl(new URL("../../resources/fox-dev", import.meta.url));
  const names = yield* fs.readDirectory(root, { recursive: true });
  const files = yield* Effect.filter(names, (name) =>
    fs.stat(path.join(root, name)).pipe(Effect.map((info) => info.type === "File")),
  );
  return yield* Effect.forEach(files, (name) =>
    fs
      .readFile(path.join(root, name))
      .pipe(Effect.map((content) => [name.replaceAll("\\", "/"), content] as const)),
  );
});

/** Agents are separate programs, so they need real files, also when the server runs from an archive. */
export const writeFoxSkills = Effect.fn("foxSkills.write")(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const plugin = path.join(directory, "fox-dev");
  const plain = path.join(directory, "plain");
  yield* fs.remove(directory, { recursive: true, force: true });
  const write = Effect.fnUntraced(function* (target: string, content: Uint8Array) {
    yield* fs.makeDirectory(path.dirname(target), { recursive: true });
    yield* fs.writeFile(target, content);
  });
  for (const [file, content] of yield* bundledFiles()) {
    yield* write(path.join(plugin, file), content);
    const [top, folder, ...rest] = file.split("/");
    if (top !== "skills" || folder === undefined || rest.length === 0) {
      if (file === "LICENSE" || file === "NOTICE.md") {
        yield* write(path.join(directory, file), content);
      }
      continue;
    }
    // Only Codex reads these.
    if (rest[0] === "agents") continue;
    yield* write(
      path.join(plain, `fox-dev-${folder}`, ...rest),
      file.endsWith(".md")
        ? new TextEncoder().encode(
            withPlainNames(
              new TextDecoder().decode(content),
              folder,
              rest.join("/") === "SKILL.md",
            ),
          )
        : content,
    );
  }
  return { plugin, plain };
});
