/** What a folder copy holds that exists nowhere else. Storage cleanup and deleting a chat ask here. */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- one native lookup instead of one per folder above.
import * as NodeFSP from "node:fs/promises";

import { GitCommandError } from "@t3tools/contracts/git";
import type { WorktreeCleanupRules } from "@t3tools/contracts/settings";
import { unquoteGitPatchPath } from "@t3tools/shared/gitPatchPath";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";

import * as LocalFiles from "../git/localFiles.ts";
import * as GitVcsDriver from "./GitVcsDriver.ts";
import { makeNestedInspection } from "./nestedInspection.ts";
import { boundFoldersStayed, BoundRepository } from "./nestedRepositories.ts";
import { PAUSED_OPERATION_STATES } from "./worktreeRemoval.ts";

export class WorktreeDirectoryReadError extends Schema.TaggedError<WorktreeDirectoryReadError>()(
  "WorktreeDirectoryReadError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Could not read the folder of a folder copy.";
  }
}

// https://bford.info/cachedir/: how Cargo, uv and others mark a folder they can fill again.
const CACHE_TAG_SIGNATURE = "Signature: 8a477f597d28d172789f06886806bc55";
const CACHE_TAG_MAX_BYTES = 4096n;
const errorCode = (error: PlatformError.PlatformError) =>
  error.cause instanceof Error && "code" in error.cause ? error.cause.code : undefined;

export type Gitlink = { readonly repository: string; readonly file: string };

export const makeWorktreeChecks = Effect.fnUntraced(function* (
  git: GitVcsDriver.GitVcsDriver["Service"],
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const nestedInspection = makeNestedInspection({
    git: (cwd, args, env) =>
      git
        .execute({
          operation: "StorageCleanup.nestedRepositories",
          cwd,
          args,
          ...(env === undefined ? {} : { env }),
        })
        .pipe(Effect.map((result) => result.stdout)),
    fileSystem: fs,
    path,
  });
  const platform = yield* HostProcess.Platform;
  const isWindows = platform === "win32";
  // Node's callback realpath lstats every ancestor on each call; on Linux the native one does
  // a single lookup. Other platforms keep the adapter, whose case handling the walk relies on.
  const canonicalDirectory = (target: string) =>
    platform === "linux"
      ? Effect.tryPromise({
          try: () => NodeFSP.realpath(target),
          catch: (cause) => new WorktreeDirectoryReadError({ cause }),
        }).pipe(Effect.catch(() => fs.realPath(target)))
      : fs.realPath(target);
  const pathKey = (target: string) => {
    const resolved = path.resolve(target);
    return isWindows ? resolved.toLowerCase() : resolved;
  };
  const insideKey = (rootKey: string, targetKey: string) =>
    targetKey.length > rootKey.length &&
    targetKey.startsWith(rootKey) &&
    (rootKey.endsWith(path.sep) || targetKey[rootKey.length] === path.sep);
  const inside = (root: string, target: string) => insideKey(pathKey(root), pathKey(target));
  // Reftable repositories store a single stopped pick or revert as a ref, with no file.
  const pausedOperationRef = Effect.fn("StorageCleanup.pausedOperationRef")(function* (
    cwd: string,
    repositoryArgs: ReadonlyArray<string> = [],
  ) {
    for (const ref of ["CHERRY_PICK_HEAD", "REVERT_HEAD"]) {
      const result = yield* git.execute({
        operation: "StorageCleanup.pausedOperationRef",
        cwd,
        args: [...repositoryArgs, "show-ref", "--exists", ref],
        allowNonZeroExit: true,
      });
      // Exit code 2 means the ref is missing. Keep the worktree on any other failure.
      if (result.exitCode !== 2) return true;
    }
    return false;
  });

  // Git status and non-forced worktree removal both skip assume-unchanged and skip-worktree files.
  const hiddenTrackedChanges = Effect.fn("StorageCleanup.hiddenTrackedChanges")(function* (
    cwd: string,
    gitlinks?: Gitlink[],
  ) {
    const inspect = (args: string[], stdin?: string) =>
      git.execute({
        operation: "StorageCleanup.hiddenTrackedChanges",
        cwd,
        args,
        ...(stdin === undefined ? {} : { stdin }),
        maxOutputBytes: 1024 * 1024,
      });
    const sparse = yield* inspect([
      "config",
      "--type=bool",
      "--default=false",
      "core.sparseCheckout",
    ]);
    // Sparse checkouts flag every file outside the cone; Git 2.37+ unflags those it finds on disk.
    const hiddenTag = sparse.stdout.trim() === "true" ? /^[a-z]$/ : /^(?:S|[a-z])$/;
    const flagged: Array<{ readonly mode: string; readonly id: string; readonly file: string }> =
      [];
    let overflow: string | null = null;
    yield* git.execute({
      operation: "StorageCleanup.hiddenTrackedChanges",
      cwd,
      args: ["-c", "core.quotePath=false", "ls-files", "-s", "-v"],
      maxOutputBytes: 64 * 1024,
      appendTruncationMarker: true,
      keepLineCallbacksAfterTruncation: true,
      progress: {
        onStdoutLine: (line) =>
          Effect.sync(() => {
            const match = /^(\S) (\d+) ([0-9a-f]+) \d\t(.*)$/s.exec(line);
            if (match === null) return;
            if (match[2] === "160000") {
              if (!gitlinks) return;
              const file = match[4]!;
              if (gitlinks.length >= 10_000) overflow = "submodule inspection exceeded the limit";
              else
                gitlinks.push({
                  repository: cwd,
                  file: file.startsWith('"') ? unquoteGitPatchPath(file) : file,
                });
              return;
            }
            if (!hiddenTag.test(match[1]!)) return;
            if (flagged.length < 10_000)
              flagged.push({ mode: match[2]!, id: match[3]!, file: match[4]! });
            else overflow = "hidden tracked files exceed the inspection limit";
          }),
      },
    });
    const changed: string[] = [];
    if (overflow !== null) return { overflow, changed };
    // Quoted names (control characters, quotes, backslashes) and names that are not valid UTF-8
    // decode to text that is not the path on disk.
    const readable: typeof flagged = [];
    for (const entry of flagged) {
      if (entry.file.startsWith('"') || entry.file.includes("\uFFFD")) changed.push(entry.file);
      else readable.push(entry);
    }
    const onDisk = yield* Effect.forEach(
      readable,
      (entry) => {
        const file = path.join(cwd, entry.file);
        return fs.readLink(file).pipe(
          Effect.map((target) => ({ ...entry, type: "SymbolicLink", target })),
          Effect.catchIf(
            (error) => errorCode(error) === "EINVAL",
            () => fs.stat(file).pipe(Effect.map((info) => ({ ...entry, type: info.type }))),
          ),
          Effect.catchIf(
            (error) => errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR",
            () => Effect.succeed(null),
          ),
        );
      },
      { concurrency: 16 },
    );
    const files: Array<{ readonly id: string; readonly file: string }> = [];
    // Without core.symlinks a tracked link is a regular file holding its target, compared unfiltered.
    const linkFiles: typeof files = [];
    for (const entry of onDisk) {
      if (entry === null) continue;
      if (entry.type === "File") (entry.mode === "120000" ? linkFiles : files).push(entry);
      else if (!("target" in entry) || entry.mode !== "120000") changed.push(entry.file);
      // Hashing a link's path would hash the file it points to.
      else if (
        (yield* inspect(["hash-object", "--stdin"], entry.target)).stdout.trim() !== entry.id
      )
        changed.push(entry.file);
    }
    const hashPaths = (entries: ReadonlyArray<{ readonly file: string }>, flags: string[]) =>
      entries.length === 0
        ? Effect.succeed([])
        : inspect(
            ["hash-object", ...flags, "--stdin-paths"],
            entries.map(({ file }) => `${file}\n`).join(""),
          ).pipe(Effect.map((result) => result.stdout.split("\n")));
    const worktreeIds = yield* hashPaths(files, []);
    const linkIds = yield* hashPaths(linkFiles, ["--no-filters"]);
    changed.push(
      ...files.filter(({ id }, i) => worktreeIds[i] !== id).map(({ file }) => file),
      ...linkFiles.filter(({ id }, i) => linkIds[i] !== id).map(({ file }) => file),
    );
    return { overflow: null, changed };
  });

  /** Whether anything but folders, links and the nested checkouts is in there. */
  const holdsFiles = Effect.fnUntraced(function* (
    root: string,
    folder: string,
    nestedCheckouts: ReadonlySet<string>,
  ) {
    const waiting = [folder];
    for (let next = waiting.pop(); next !== undefined; next = waiting.pop()) {
      if (nestedCheckouts.has(next)) continue;
      for (const { name, type } of yield* fs.readDirectoryEntries(path.join(root, next))) {
        if (type === "Directory") waiting.push(`${next}/${name}`);
        else if (type !== "SymbolicLink") return true;
      }
    }
    return false;
  });

  /** Ignored files no tool makes again, without the checkouts in there that are looked at alone. */
  const localFiles = Effect.fn("StorageCleanup.localFiles")(function* (
    cwd: string,
    nestedCheckouts: ReadonlySet<string> = new Set(),
  ) {
    const found = yield* LocalFiles.find(cwd).pipe(
      Effect.provideService(GitVcsDriver.GitVcsDriver, git),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );
    const files = yield* Effect.filter(found.files, (name) =>
      name.endsWith("/")
        ? holdsFiles(cwd, name.slice(0, -1), nestedCheckouts).pipe(Effect.orElseSucceed(() => true))
        : Effect.succeed(true),
    );
    return { ...found, files, count: found.count - (found.files.length - files.length) };
  });

  const localChangesReason = Effect.fn("StorageCleanup.localChangesReason")(function* (
    cwd: string,
    rules: WorktreeCleanupRules,
    /** Paths of checkouts inspected on their own; a gitlink there may differ only on disk. */
    nestedCheckouts: ReadonlySet<string> = new Set(),
    /** Reuse the streamed index listing when submodule inspection follows. */
    gitlinks?: Gitlink[],
  ) {
    const status = yield* git.execute({
      operation: "StorageCleanup.localChanges",
      cwd,
      args: [
        "status",
        "--porcelain=v1",
        "-z",
        "--ignore-submodules=none",
        rules.worktreeKeepWhen === "tracked-changes"
          ? "--untracked-files=no"
          : "--untracked-files=normal",
      ],
      maxOutputBytes: 64 * 1024,
      appendTruncationMarker: true,
    });
    if (status.stdoutTruncated) return "local changes exceed the inspection limit";
    const records = status.stdout.split("\0").filter(Boolean);
    let count = 0;
    for (let i = 0; i < records.length; i++) {
      const record = records[i]!;
      if (record[0] === " " && nestedCheckouts.has(record.slice(3))) continue;
      count++;
      if (/^[RC]|^.[RC]/.test(record)) i++;
    }
    if (count > 0) return `has uncommitted changes (${count} ${count === 1 ? "file" : "files"})`;
    const hidden = yield* hiddenTrackedChanges(
      cwd,
      rules.worktreeKeepWhen === "tracked-changes" ? undefined : gitlinks,
    );
    if (hidden.overflow !== null) return hidden.overflow;
    if (hidden.changed.length > 0)
      return `has uncommitted changes hidden from git status (${hidden.changed[0]})`;
    if (rules.worktreeKeepWhen !== "any-local-files") {
      const own = yield* localFiles(cwd, nestedCheckouts);
      return own.count === 0
        ? null
        : `has ignored files that no tool makes again (${own.files.slice(0, 3).join(", ")})`;
    }
    const file = yield* Effect.scoped(
      Effect.gen(function* () {
        const found = yield* Deferred.make<string | null, GitCommandError>();
        const fiber = yield* git
          .execute({
            operation: "StorageCleanup.ignoredFiles",
            cwd,
            args: [
              "-c",
              "core.quotePath=false",
              "ls-files",
              "--others",
              "--ignored",
              "--exclude-standard",
              "--directory",
            ],
            maxOutputBytes: 64 * 1024,
            appendTruncationMarker: true,
            keepLineCallbacksAfterTruncation: true,
            progress: {
              onStdoutLine: (line) => {
                const entry = line.startsWith('"') ? unquoteGitPatchPath(line) : line;
                return entry === "" || /(^|\/)node_modules\/$/.test(entry)
                  ? Effect.void
                  : Deferred.succeed(found, entry).pipe(Effect.asVoid);
              },
            },
          })
          .pipe(
            Effect.onExit((exit) =>
              Exit.isSuccess(exit)
                ? Deferred.succeed(found, null)
                : Deferred.failCause(found, exit.cause),
            ),
            Effect.forkScoped,
          );
        const firstIgnored = yield* Deferred.await(found);
        yield* Fiber.interrupt(fiber);
        return firstIgnored;
      }),
    );
    return file === null ? null : `has ignored files (${file})`;
  });

  // Ignored `node_modules`, and ignored folders their own tool tagged as a cache. Any other may be
  // handmade. Git lists only folders that track nothing, never a symlink or a repository. HEAD
  // counts as tracked too: after `git rm --cached`, an edit to the file exists only on disk.
  // Folders are grouped by what has to go together.
  const rebuildableFolders = Effect.fn("StorageCleanup.rebuildableFolders")(function* (
    root: string,
    rules: WorktreeCleanupRules,
  ) {
    // Bound to this folder, so `core.worktree` can't make Git answer for another one.
    const env = { GIT_DIR: path.join(root, ".git"), GIT_WORK_TREE: root };
    const ignored = yield* git.execute({
      operation: "StorageCleanup.rebuildableFolders",
      cwd: root,
      args: [
        "-c",
        "core.quotePath=true",
        "ls-files",
        "--others",
        "--ignored",
        "--exclude-standard",
        "--directory",
        "--with-tree=HEAD",
      ],
      env,
      maxOutputBytes: 16 * 1024 * 1024,
      appendTruncationMarker: true,
    });
    if (ignored.stdoutTruncated) return [];
    // By the path Git is asked about below.
    const packages = new Map<string, string>();
    const caches = new Map<string, string>();
    for (const line of ignored.stdout.split("\n")) {
      const entry = line.startsWith('"') ? unquoteGitPatchPath(line) : line;
      // A name that is not valid UTF-8 decodes to text that is not the path on disk.
      if (!entry.endsWith("/") || entry.includes("\uFFFD")) continue;
      const name = entry.slice(0, -1);
      const folder = path.join(root, name);
      // Windows Git lists a junction as a folder, and its target can be anywhere.
      const real = yield* canonicalDirectory(folder).pipe(Effect.orElseSucceed(() => null));
      if (real !== folder) continue;
      if (path.basename(folder) === "node_modules") {
        packages.set(name, folder);
        continue;
      }
      // This rule promises to keep every ignored file outside node_modules.
      if (rules.worktreeKeepWhen === "any-local-files") continue;
      const tagged = yield* Effect.gen(function* () {
        const tag = path.join(folder, "CACHEDIR.TAG");
        const { type, size } = yield* fs.lstat(tag);
        if (type !== "File" || size > CACHE_TAG_MAX_BYTES) return false;
        const start = (yield* fs.readFile(tag)).subarray(0, CACHE_TAG_SIGNATURE.length);
        return Buffer.from(start).toString("latin1") === CACHE_TAG_SIGNATURE;
      }).pipe(Effect.orElseSucceed(() => false));
      if (tagged) caches.set(name, folder);
    }
    const found = [...packages.keys(), ...caches.keys()];
    if (found.length === 0) return [];
    // Git also lists a folder its rules keep when everything inside happens to be ignored, such as
    // a lone .env. Only a rule for the folder itself says that all of it can go.
    const checked = yield* git.execute({
      operation: "StorageCleanup.ignoredFolders",
      cwd: root,
      args: ["check-ignore", "-z", "--stdin"],
      env,
      stdin: found.map((name) => `${name}\0`).join(""),
      allowNonZeroExit: true,
      maxOutputBytes: 16 * 1024 * 1024,
    });
    const names = checked.stdout.split("\0");
    const installed = names.flatMap((name) => packages.get(name) ?? []);
    const cached = names.flatMap((name) => (caches.has(name) ? [[caches.get(name)!]] : []));
    return installed.length === 0 ? cached : [installed, ...cached];
  });

  const submoduleRemoval = Effect.fn("StorageCleanup.submoduleRemoval")(
    function* (
      cwd: string,
      rules: WorktreeCleanupRules,
      gitlinks: Gitlink[],
      nestedCheckouts?: ReadonlySet<string>,
    ) {
      const inspect = (args: string[]) =>
        git.execute({
          operation: "StorageCleanup.submodules",
          cwd,
          args,
          maxOutputBytes: 64 * 1024,
          appendTruncationMarker: true,
        });
      const admin = yield* inspect(["rev-parse", "--absolute-git-dir"]);
      if (admin.stdoutTruncated || admin.stderrTruncated)
        return { force: false, reason: "submodule inspection exceeded the limit" };
      const gitDir = admin.stdout.replace(/\n$/, "");
      const modules = path.join(gitDir, "modules");
      const stored = yield* fs.exists(modules);
      let paths: string[] = [];
      if (stored || (yield* fs.exists(path.join(cwd, ".gitmodules")))) {
        const populated = yield* inspect([
          "submodule",
          "foreach",
          "--recursive",
          "--quiet",
          'printf "%s\\0" "$toplevel/$sm_path"',
        ]);
        if (populated.stdoutTruncated || populated.stderrTruncated)
          return { force: false, reason: "submodule inspection exceeded the limit" };
        paths = populated.stdout.split("\0").filter(Boolean);
      } else if (gitlinks.length === 0) {
        return { force: false, reason: null };
      }
      const pending = [modules];
      const submodules: Array<NonNullable<(typeof BoundRepository)["Service"]>> = [];
      for (const submodule of paths) {
        const repository = yield* nestedInspection.bind(submodule, gitDir, cwd);
        // Looking for changes runs the repository's own settings, which an agent may have written.
        if (repository === null)
          return { force: false, reason: "a repository inside it keeps its own git folder" };
        submodules.push(repository);
        pending.push(repository.gitDir);
      }
      const visited = new Set<string>();
      while (pending.length > 0) {
        const directory = pending.pop()!;
        if (!(yield* fs.exists(directory))) continue;
        const canonical = yield* fs.realPath(directory);
        if (visited.has(canonical)) continue;
        visited.add(canonical);
        if (visited.size > 10_000)
          return { force: false, reason: "submodule inspection exceeded the limit" };
        if ((yield* fs.stat(directory)).type !== "Directory")
          return { force: false, reason: "submodule repository could not be inspected" };
        if (yield* fs.exists(path.join(directory, "HEAD"))) {
          const unpushed = yield* inspect([
            "--git-dir",
            directory,
            "--work-tree",
            cwd,
            "rev-list",
            "--max-count=1",
            "HEAD",
            // Checkpoint refs hold workspace snapshots, not commits a user could lose.
            "--exclude=refs/t3/*",
            "--exclude=refs/fox/*",
            "--all",
            "--reflog",
            "--not",
            "--remotes",
          ]);
          if (unpushed.stdoutTruncated || unpushed.stderrTruncated)
            return { force: false, reason: "submodule inspection exceeded the limit" };
          if (unpushed.stdout.trim() !== "")
            return { force: false, reason: "submodule has commits not on a remote-tracking ref" };
          for (const state of PAUSED_OPERATION_STATES) {
            if (yield* fs.exists(path.join(directory, state)))
              return { force: false, reason: "submodule has a git operation in progress" };
          }
          if (
            (yield* fs.exists(path.join(directory, "reftable"))) &&
            (yield* pausedOperationRef(cwd, ["--git-dir", directory, "--work-tree", cwd]))
          )
            return { force: false, reason: "submodule has a git operation in progress" };
          pending.push(path.join(directory, "modules"));
        } else {
          for (const name of yield* fs.readDirectory(directory))
            pending.push(path.join(directory, name));
        }
      }
      // Check files after walking stored history to shorten the gap before forced removal.
      for (const repository of submodules) {
        const changes = yield* localChangesReason(
          repository.workTree,
          rules,
          undefined,
          gitlinks,
        ).pipe(Effect.provideService(BoundRepository, repository));
        if (changes !== null) return { force: false, reason: `submodule ${changes}` };
        const stayed = yield* boundFoldersStayed.pipe(
          Effect.provideService(BoundRepository, repository),
        );
        if (!stayed)
          return { force: false, reason: "a submodule was replaced while it was checked" };
      }
      const force = stored || paths.length > 0;
      if (gitlinks.length > 0) {
        const root = yield* fs.realPath(cwd);
        // Status and foreach omit files in gitlinks that were never initialized or were deinitialized.
        const populatedPaths = new Set(paths.map(pathKey));
        const unchecked: string[] = [];
        for (const { repository, file } of gitlinks) {
          const submodule = path.resolve(repository === cwd ? root : repository, file);
          if (file.includes("\uFFFD") || !inside(root, submodule))
            return { force: false, reason: "submodules could not be inspected" };
          if (repository === cwd && nestedCheckouts?.has(file)) continue;
          if (!populatedPaths.has(pathKey(submodule)) && (yield* fs.exists(submodule)))
            unchecked.push(submodule);
        }
        let inspected = unchecked.length;
        while (unchecked.length > 0) {
          if (inspected > 10_000)
            return { force: false, reason: "submodule inspection exceeded the limit" };
          const target = unchecked.pop()!;
          if (
            (yield* fs.realPath(target)) !== path.resolve(target) ||
            (yield* fs.stat(target)).type !== "Directory"
          )
            return { force: false, reason: "submodule has local files" };
          if (path.basename(target) === "node_modules") continue;
          const names = yield* fs.readDirectory(target);
          inspected += names.length;
          for (const name of names) unchecked.push(path.join(target, name));
        }
      }
      return { force, reason: null };
    },
    Effect.orElseSucceed(() => ({ force: false, reason: "submodules could not be inspected" })),
  );

  return {
    canonicalDirectory,
    pathKey,
    insideKey,
    inside,
    pausedOperationRef,
    hiddenTrackedChanges,
    localFiles,
    localChangesReason,
    rebuildableFolders,
    submoduleRemoval,
  };
});
