import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { changedCode, type ChangeHunk } from "./collisionChanges.ts";

const MAX_FILE_BYTES = 96_000;
const MAX_FILES = 100;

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
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const run = Effect.fn("CollisionGuard.git")(function* (
    cwd: string,
    args: ReadonlyArray<string>,
    limit = MAX_FILE_BYTES,
  ) {
    const result = yield* git
      .execute({
        operation: "collisionGuard.read",
        cwd,
        args: ["--literal-pathspecs", ...args],
        env: { GIT_OPTIONAL_LOCKS: "0" },
        timeoutMs: 2_000,
        maxOutputBytes: limit,
        appendTruncationMarker: true,
        stopAtOutputLimit: true,
        raisesOomScore: true,
      })
      .pipe(Effect.option);
    return result._tag === "Some" && !result.value.stdoutTruncated
      ? result.value.stdout
      : undefined;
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
      if (real !== file) return undefined;
      const { size, type } = yield* fs.stat(file);
      if (type !== "File" || size > BigInt(MAX_FILE_BYTES)) return undefined;
      const text = yield* fs.readFileString(real);
      return text.includes("\0") ? undefined : text;
    },
    Effect.orElseSucceed(() => undefined),
  );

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
  ) {
    const base = yield* squashBase(cwd, mergeBase, mainHead);
    const [tracked, untracked] = yield* Effect.all(
      [
        run(cwd, ["diff", "--name-only", "--no-renames", "-z", base, "--"]),
        run(cwd, ["ls-files", "--others", "--exclude-standard", "-z"]),
      ],
      { concurrency: 2 },
    );
    if (tracked === undefined || untracked === undefined) return [];
    const added = new Set(untracked.split("\0"));
    const paths = [...new Set([...tracked.split("\0"), ...added])].filter(permittedPath);
    return (yield* Effect.forEach(
      paths.slice(0, MAX_FILES),
      (path) =>
        Effect.gen(function* () {
          const current = yield* readFile(cwd, path);
          if (added.has(path)) {
            if (current === undefined) return [];
            const integrated =
              base === mainHead ? undefined : yield* run(cwd, ["show", `${mainHead}:${path}`]);
            if (current === integrated) return [];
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
          if (patch === undefined) return [];
          const hunks = patchHunks(patch);
          if (
            hunks.length === 0 ||
            (current === undefined && !patch.includes("\ndeleted file mode "))
          )
            return [];
          const blob = yield* run(cwd, ["show", `${base}:${path}`]);
          if (blob === undefined && !patch.includes("\nnew file mode ")) return [];
          const old = blob ?? "";
          const integrated =
            base === mainHead ? old : yield* run(cwd, ["show", `${mainHead}:${path}`]);
          if ((current ?? "") === (integrated ?? "")) return [];
          return changedCode(path, old, current ?? "", hunks, integrated ?? "");
        }),
      { concurrency: 3 },
    )).flat();
  });

  return { run, identify, changes };
});
