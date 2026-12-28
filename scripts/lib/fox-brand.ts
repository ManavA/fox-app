import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

// Profile folders, app bundles and user agents of upstream installs keep their name.
// So does the text that says where data goes: "T3 Tools, the makers of T3 Code".
// The built theme group and the theme with its own ID use upstream’s name.
const UPSTREAM_NAME =
  /(?<!T3 Tools[^"\n]{0,40})(?<!["'`]t3-code["'`]\s*:\s*["'`])(?<!["'`]fox-t3-code["'`]\s*,\s*["'`]?label["'`]?\s*:\s*["'`])T3 Code(?! \((?:Alpha|Beta|Dev|Nightly)\)|\/|\.app)/g;
const GERMAN_COMPOUND = /T3-Code-(?=\p{Lu}\p{Ll})/gu;
const BRANDED_FILE = /\.(?:js|mjs|cjs|json|html|webmanifest)$/;
const LEGAL_FILE = "third-party-licenses.json";

export function brandFoxText(text: string): string {
  return text.replace(UPSTREAM_NAME, "Fox").replace(GERMAN_COMPOUND, "Fox-");
}

/** Names the app Fox in built output, so upstream merges keep the source strings and their ids. */
export const brandFoxDirectory = Effect.fn("brandFoxDirectory")(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const names = yield* fs.readDirectory(directory, { recursive: true });
  const changes = yield* Effect.forEach(
    names.filter((name) => BRANDED_FILE.test(name) && path.basename(name) !== LEGAL_FILE),
    Effect.fnUntraced(function* (name) {
      const file = path.join(directory, name);
      if ((yield* fs.stat(file)).type !== "File") return 0;
      const text = yield* fs.readFileString(file);
      const branded = brandFoxText(text);
      if (branded === text) return 0;
      yield* fs.writeFileString(file, branded);
      return 1;
    }),
    { concurrency: 16 },
  );
  return changes.reduce<number>((total, change) => total + change, 0);
});
