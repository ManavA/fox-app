import { fileContentRevision } from "@t3tools/shared/fileContentRevision";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";

const CACHE_MARK = "Signature: 8a477f597d28d172789f06886806bc55";
const TOOL_FOLDERS = new Set([
  ".angular",
  ".build",
  ".gradle",
  ".mypy_cache",
  ".next",
  ".nuxt",
  ".parcel-cache",
  ".pytest_cache",
  ".ruff_cache",
  ".svelte-kit",
  ".turbo",
  "__pycache__",
  "DerivedData",
]);
/** Common words, so they count as build output only beside the file of a build tool. */
const OUTPUT_FOLDERS = new Set(["build", "dist", "out", "target"]);
const BUILD_FILES = [
  "package.json",
  "Cargo.toml",
  "Package.swift",
  "build.gradle",
  "build.gradle.kts",
  "pom.xml",
  "CMakeLists.txt",
  "pyproject.toml",
  "setup.py",
];
const TOOL_FILES = /^(?:\.DS_Store|\.eslintcache|.+\.tsbuildinfo|.+\.py[co])$/;
/** What people keep by hand, wherever it lies. */
const OWN_FILES =
  /^(?:\.git|\.env.*|.+\.env|.+\.(?:db|sqlite3?|sql|dump|bak|pem|key|p12|pfx|jks|keystore|mobileprovision|csv|xlsx?|docx?|psd|zip)|.*(?:secret|credential|password).*)$/i;
const SCAN_LIMIT = 20_000;
/** A bigger file counts as different, so that nothing large is read twice. */
const SAME_BYTES = 1024 * 1024;
const SHOWN = 50;
const LIST_BYTES = 16 * 1024 * 1024;

export interface LocalFiles {
  readonly files: ReadonlyArray<string>;
  readonly count: number;
  /** Names the whole list, so a later yes covers only what was shown. */
  readonly revision: string;
}

/**
 * The ignored files of a folder copy that no build tool makes again and that the main project
 * folder does not hold with the same content. In doubt a file is listed.
 */
export const find = Effect.fn("GitLocalFiles.find")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const list = (yield* git.execute({
    operation: "GitLocalFiles.find",
    cwd: root,
    args: ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"],
    maxOutputBytes: LIST_BYTES,
  })).stdout
    .split("\0")
    .filter(Boolean);

  const plain = Effect.fnUntraced(function* (folder: string) {
    const waiting = [folder];
    let seen = 0;
    for (let next = waiting.pop(); next !== undefined; next = waiting.pop()) {
      for (const { name, type } of yield* fs.readDirectoryEntries(next)) {
        seen += 1;
        if (seen > SCAN_LIMIT || OWN_FILES.test(name)) return false;
        if (type === "Directory") waiting.push(path.join(next, name));
      }
    }
    return true;
  });
  const marked = (folder: string) =>
    fs.readFileString(path.join(folder, "CACHEDIR.TAG")).pipe(
      Effect.map((text) => text.startsWith(CACHE_MARK)),
      Effect.orElseSucceed(() => false),
    );
  const folders = list.filter((entry) => entry.endsWith("/")).map((entry) => entry.slice(0, -1));
  const ruled = new Set(
    folders.length === 0
      ? []
      : (yield* git.execute({
          operation: "GitLocalFiles.find",
          cwd: root,
          args: ["check-ignore", "-z", "--stdin"],
          stdin: folders.map((folder) => `${folder}\0`).join(""),
          allowNonZeroExit: true,
        })).stdout.split("\0"),
  );
  const holders = new Set<string>();
  for (const entry of list)
    for (
      let at = entry.indexOf("/");
      at >= 0 && at < entry.length - 1;
      at = entry.indexOf("/", at + 1)
    )
      holders.add(entry.slice(0, at + 1));
  const again = Effect.fnUntraced(
    function* (entry: string) {
      const name = path.basename(entry);
      if (entry.includes("\uFFFD")) return false;
      if (!entry.endsWith("/"))
        // What a link points at stays.
        return (
          TOOL_FILES.test(name) ||
          (yield* fs.readLink(path.join(root, entry)).pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          ))
        );
      // Git also lists a folder that only happens to hold ignored files, and then those files too.
      if (!ruled.has(entry.slice(0, -1))) return holders.has(entry);
      const folder = path.join(root, entry);
      if (name === "node_modules" || (yield* marked(folder))) return true;
      if (TOOL_FOLDERS.has(name)) return yield* plain(folder);
      if (!OUTPUT_FOLDERS.has(name)) return false;
      const beside = yield* Effect.forEach(BUILD_FILES, (file) =>
        fs.exists(path.join(path.dirname(folder), file)),
      );
      return beside.includes(true) && (yield* plain(folder));
    },
    Effect.orElseSucceed(() => false),
  );

  const files: Array<string> = [];
  for (const entry of list) if (!(yield* again(entry))) files.push(entry);
  const main = files.length === 0 ? null : yield* mainFolder(root);
  const own = main === null ? files : yield* Effect.filter(files, isOther(root, main));
  return {
    files: own.slice(0, SHOWN),
    count: own.length,
    revision: fileContentRevision(own.join("\0")),
  } satisfies LocalFiles;
});

/** The project folder that a folder copy belongs to. A bare repository and a submodule have none. */
const mainFolder = Effect.fnUntraced(
  function* (root: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const git = yield* GitVcsDriver.GitVcsDriver;
    const { stdout } = yield* git.execute({
      operation: "GitLocalFiles.mainFolder",
      cwd: root,
      args: ["rev-parse", "--git-common-dir"],
    });
    const common = yield* fs.realPath(path.resolve(root, stdout.replace(/\r?\n$/, "")));
    const main = path.dirname(common);
    return path.basename(common) === ".git" && main !== (yield* fs.realPath(root)) ? main : null;
  },
  Effect.orElseSucceed(() => null),
);

const isOther = (root: string, main: string) =>
  Effect.fnUntraced(
    function* (entry: string) {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const realRoot = yield* fs.realPath(root);
      const waiting = [entry.replace(/\/$/, "")];
      let seen = 0;
      for (let next = waiting.pop(); next !== undefined; next = waiting.pop()) {
        seen += 1;
        const mine = path.join(realRoot, next);
        const theirs = path.join(main, next);
        // A link in the project could lead back into this copy.
        if (seen > SCAN_LIMIT || (yield* fs.realPath(theirs)) !== theirs) return true;
        const info = yield* fs.lstat(mine);
        const other = yield* fs.lstat(theirs);
        if (info.type !== other.type) return true;
        if (info.type === "Directory") {
          for (const name of yield* fs.readDirectory(mine)) waiting.push(path.join(next, name));
          continue;
        }
        if (info.type !== "File" || info.size > SAME_BYTES || info.size !== other.size) return true;
        const [left, right] = [yield* fs.readFile(mine), yield* fs.readFile(theirs)];
        if (Buffer.compare(left, right) !== 0) return true;
      }
      return false;
    },
    Effect.orElseSucceed(() => true),
  );

/** Whether a tracked file that Git was told not to look at is on disk; it can hold edits. */
export const hidesEdits = Effect.fn("GitLocalFiles.hidesEdits")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const entries = (yield* git.execute({
    operation: "GitLocalFiles.hidesEdits",
    cwd: root,
    args: ["ls-files", "-v", "-z"],
    maxOutputBytes: LIST_BYTES,
  })).stdout.split("\0");
  for (const entry of entries) {
    if (!/^[a-zS] /.test(entry)) continue;
    if (yield* fs.exists(path.join(root, entry.slice(2))).pipe(Effect.orElseSucceed(() => true)))
      return true;
  }
  return false;
});
