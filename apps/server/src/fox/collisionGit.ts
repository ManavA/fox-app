import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import type { ChangedCode } from "./collisionGuard.ts";
import { changedCode, type ChangeHunk } from "./collisionChanges.ts";

const MAX_FILE_BYTES = 96_000;
const MAX_FILES = 16;
const CONCURRENT_FILES = 4;

interface ScanProgress {
  readonly base: string;
  readonly head: string;
  after: string | null;
  previous: Map<string, ReadonlyArray<ChangedCode>>;
  current: Map<string, ReadonlyArray<ChangedCode>>;
  readonly failedPaths: Set<string>;
}

function permittedPath(path: string): boolean {
  return (
    path.length > 0 &&
    !path
      .split("/")
      .some(
        (part) =>
          part === "" ||
          part === "." ||
          part === ".." ||
          /(^|[._-])(?:env|secrets?|credentials?|tokens?|passwords?|sign[-_]?in|auth)([._-]|$)|\.(?:pem|key|p12|pfx)$/iu.test(
            part,
          ) ||
          /^(?:\.ssh|\.aws|\.git|\.codex|\.claude|id_rsa|id_ed25519)$/iu.test(part),
      )
  );
}

export function patchHunks(patch: string): ReadonlyArray<ChangeHunk> {
  const hunks: ChangeHunk[] = [];
  for (const block of patch.split(/\n(?=@@ -)/u).slice(1)) {
    const [header, ...lines] = block.split("\n");
    const range = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u.exec(header ?? "");
    if (range === null) continue;
    hunks.push({
      start: Number(range[1]),
      count: Number(range[2] ?? 1),
      newStart: Number(range[3]),
      newCount: Number(range[4] ?? 1),
      before: lines
        .filter((line) => line.startsWith("-"))
        .map((line) => line.slice(1))
        .join("\n"),
      after: lines
        .filter((line) => line.startsWith("+"))
        .map((line) => line.slice(1))
        .join("\n"),
    });
  }
  return hunks;
}

export const makeCollisionGit = Effect.gen(function* () {
  const git = yield* GitVcsDriver.GitVcsDriver;
  const vcsProcess = yield* VcsProcess.VcsProcess;
  const progress = new Map<string, ScanProgress>();
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const execute = Effect.fn("CollisionGuard.git")(function* (
    cwd: string,
    args: ReadonlyArray<string>,
    limit = MAX_FILE_BYTES,
    allowNonZeroExit = false,
  ) {
    const result = yield* git
      .execute({
        operation: "collisionGuard.read",
        cwd,
        args: ["--literal-pathspecs", ...args],
        env: { GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" },
        allowNonZeroExit,
        timeoutMs: 2_000,
        maxOutputBytes: limit,
        appendTruncationMarker: true,
        stopAtOutputLimit: true,
        raisesOomScore: true,
      })
      .pipe(Effect.option);
    return result._tag === "Some" && !result.value.stdoutTruncated ? result.value : undefined;
  });
  const run = (cwd: string, args: ReadonlyArray<string>, limit?: number) =>
    execute(cwd, args, limit).pipe(Effect.map((result) => result?.stdout));
  const readBlob = Effect.fn("CollisionGuard.readBlob")(function* (
    cwd: string,
    ref: string,
    path: string,
  ) {
    const result = yield* execute(cwd, ["show", ref + ":" + path], MAX_FILE_BYTES, true);
    if (result?.exitCode === 0) return { text: result.stdout };
    if (
      result &&
      /^fatal: path .* (?:does not exist in|exists on disk, but not in) /u.test(result.stderr)
    ) {
      return { text: undefined };
    }
    return undefined;
  });

  const identify = Effect.fn("CollisionGuard.identify")(function* (cwd: string) {
    const checkout = yield* run(cwd, [
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
      "--show-toplevel",
    ]);
    const [common, root] = checkout?.trimEnd().split("\n") ?? [];
    return common && root ? { common, root } : undefined;
  });

  const readFile = Effect.fn("CollisionGuard.readFile")(
    function* (cwd: string, path: string) {
      const file = paths.join(cwd, path);
      const real = yield* fs.realPath(file);
      if (real !== file) return null;
      const { size, type } = yield* fs.stat(file);
      if (type !== "File" || size > BigInt(MAX_FILE_BYTES)) return null;
      const text = yield* fs.readFileString(real);
      return text.includes("\0") ? null : text;
    },
    Effect.catch((error) =>
      error.reason._tag === "NotFound" ? Effect.succeed(null) : Effect.undefined,
    ),
  );

  const listPathPage = Effect.fn("CollisionGuard.listPathPage")(function* (
    cwd: string,
    args: ReadonlyArray<string>,
    after: string | null,
  ) {
    const decoder = new TextDecoder();
    let remainder = "";
    let page: string[] = [];
    const result = yield* vcsProcess
      .run({
        operation: "collisionGuard.listPaths",
        command: "git",
        cwd,
        args: ["--literal-pathspecs", ...args],
        env: { GIT_OPTIONAL_LOCKS: "0" },
        timeoutMs: 2_000,
        maxOutputBytes: 1,
        outputMode: "truncate",
        onStdoutChunk: (chunk) => {
          const entries = (remainder + decoder.decode(chunk, { stream: true })).split("\0");
          remainder = entries.pop() ?? "";
          page = [
            ...new Set([
              ...page,
              ...entries.filter((path) => (after === null || path > after) && permittedPath(path)),
            ]),
          ]
            .sort()
            .slice(0, MAX_FILES + 1);
        },
      })
      .pipe(Effect.option);
    return result._tag === "Some" && remainder === "" ? page : undefined;
  });

  const readChanges = Effect.fn("CollisionGuard.readChanges")(function* (
    cwd: string,
    base: string,
    mainHead: string,
    path: string,
    added: boolean,
    /** Where an own copy left the project; unset for other worktrees. */
    left?: string | undefined,
  ) {
    const current = yield* readFile(cwd, path);
    if (current === undefined) return undefined;
    if (added) {
      if (current === null) return [];
      if (base !== mainHead) {
        const started = yield* readBlob(cwd, base, path);
        if (started?.text === current) return [];
        const integrated = yield* readBlob(cwd, mainHead, path);
        if (!integrated) return undefined;
        if (current === integrated.text) return [];
      }
      return changedCode(path, "", current, [
        {
          start: 0,
          count: 0,
          newStart: 1,
          newCount: current.split("\n").length,
          before: "",
          after: current,
        },
      ]);
    }
    const patch = yield* run(cwd, [
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      "--no-color",
      "--unified=0",
      base,
      "--",
      path,
    ]);
    if (patch === undefined) return undefined;
    const hunks = patchHunks(patch);
    if (hunks.length === 0 || (current === null && !patch.includes("\ndeleted file mode "))) {
      return [];
    }
    const baseBlob = yield* readBlob(cwd, base, path);
    if (!baseBlob || (baseBlob.text === undefined && !patch.includes("\nnew file mode "))) {
      return undefined;
    }
    const old = baseBlob.text ?? "";
    const committed = base === mainHead ? baseBlob : yield* readBlob(cwd, mainHead, path);
    if (!committed) return undefined;
    // Without a commit since then, the committed text is where a chat may go back to, not its result.
    const unmoved =
      left !== undefined &&
      (left === mainHead || (yield* readBlob(cwd, left, path))?.text === committed.text);
    const integrated = unmoved ? baseBlob : committed;
    if ((current ?? "") === (integrated.text ?? "")) return [];
    return changedCode(path, old, current ?? "", hunks, integrated.text ?? "");
  });

  const squashBase = Effect.fn("CollisionGuard.squashBase")(function* (
    cwd: string,
    base: string,
    mainHead: string,
  ) {
    if (base === mainHead) return base;
    const log = yield* run(cwd, [
      "log",
      "--first-parent",
      "--max-count=64",
      "--format=%B",
      "-z",
      `${base}..${mainHead}`,
    ]);
    const squashed = new Set(
      (log ?? "")
        .split("\0")
        .flatMap((message) =>
          message.startsWith("Squashed commit of the following:")
            ? [...message.matchAll(/^commit ([0-9a-f]{40}|[0-9a-f]{64})$/gm)].map(
                (match) => match[1]!,
              )
            : [],
        ),
    );
    if (squashed.size === 0) return base;
    const workerCommits = yield* run(cwd, [
      "rev-list",
      "--first-parent",
      "--max-count=64",
      `${base}..HEAD`,
    ]);
    return workerCommits?.split("\n").find((commit) => squashed.has(commit)) ?? base;
  });

  const changes = Effect.fn("CollisionGuard.changes")(function* (
    cwd: string,
    mergeBase: string,
    mainHead: string,
    /** What a chat's own copy began with, uncommitted files of the project included. */
    start?: string | undefined,
  ) {
    const base = start ?? (yield* squashBase(cwd, mergeBase, mainHead));
    const existing = progress.get(cwd);
    const scan: ScanProgress =
      existing?.base === base && existing.head === mainHead
        ? existing
        : {
            base,
            head: mainHead,
            after: null,
            previous: new Map(),
            current: new Map(),
            failedPaths: new Set(),
          };
    progress.set(cwd, scan);
    const snapshot = (partial: boolean) => {
      const visible = new Map(scan.previous);
      for (const [path, edits] of scan.current) visible.set(path, edits);
      return { partial, changes: [...visible.values()].flat() };
    };
    const [tracked, untracked] = yield* Effect.all(
      [
        listPathPage(cwd, ["diff", "--name-only", "--no-renames", "-z", base, "--"], scan.after),
        listPathPage(cwd, ["ls-files", "--others", "--exclude-standard", "-z"], scan.after),
      ],
      { concurrency: 2 },
    );
    if (tracked === undefined || untracked === undefined) return snapshot(true);
    const added = new Set(untracked);
    const pending = [...new Set([...tracked, ...untracked])].sort();
    const page = pending.slice(0, MAX_FILES);
    for (let offset = 0; offset < page.length; offset += CONCURRENT_FILES) {
      const batch = page.slice(offset, offset + CONCURRENT_FILES);
      const entries = yield* Effect.forEach(
        batch,
        (path) =>
          readChanges(
            cwd,
            base,
            mainHead,
            path,
            added.has(path),
            start === undefined ? undefined : mergeBase,
          ),
        { concurrency: CONCURRENT_FILES },
      );
      for (const [index, path] of batch.entries()) {
        const edits = entries[index];
        if (!edits) {
          scan.failedPaths.add(path);
        } else {
          scan.previous.delete(path);
          if (edits.length > 0) scan.current.set(path, edits);
        }
      }
      scan.after = batch.at(-1)!;
    }
    if (pending.length > MAX_FILES) return snapshot(true);
    for (const path of scan.failedPaths) {
      const previous = scan.previous.get(path);
      if (previous) scan.current.set(path, previous);
    }
    const partial = scan.failedPaths.size > 0;
    scan.failedPaths.clear();
    scan.previous = scan.current;
    scan.current = new Map();
    scan.after = null;
    return snapshot(partial);
  });

  const retain = (roots: ReadonlySet<string>) => {
    for (const root of progress.keys()) if (!roots.has(root)) progress.delete(root);
  };

  return { run, identify, changes, retain };
});
