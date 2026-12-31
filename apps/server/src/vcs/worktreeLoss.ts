/** What would be gone for good if a folder copy were deleted now. */
import { trimAsciiWhitespace } from "@t3tools/contracts/baseSchemas";
import { GitCommandError, type VcsWorktreeLoss } from "@t3tools/contracts/git";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { fileContentRevision } from "@t3tools/shared/fileContentRevision";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import type * as GitVcsDriver from "./GitVcsDriver.ts";
import { type Gitlink, makeWorktreeChecks } from "./worktreeChecks.ts";

const NAMES_SHOWN = 5;
const LIST_MAX_BYTES = 16 * 1024 * 1024;

interface FoundLoss {
  readonly uncommitted: ReadonlyArray<string>;
  readonly hidden: ReadonlyArray<string>;
  readonly ignored: ReadonlyArray<string>;
  readonly ignoredCount: number;
  readonly lostCommits: number;
  readonly unpushedCommits: number;
  readonly submodules: string | null;
  readonly repositories: ReadonlyArray<string>;
  readonly branch: string | null;
  /** Changes when anything that would be lost changes. */
  readonly marks: ReadonlyArray<string>;
  /** Git deletes a copy with submodules only by force, however clean it is. */
  readonly needsForce: boolean;
}

const NOTHING: FoundLoss = {
  uncommitted: [],
  hidden: [],
  ignored: [],
  ignoredCount: 0,
  lostCommits: 0,
  unpushedCommits: 0,
  submodules: null,
  repositories: [],
  branch: null,
  marks: [],
  needsForce: false,
};

export const makeWorktreeLoss = Effect.fnUntraced(function* (
  git: GitVcsDriver.GitVcsDriver["Service"],
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;
  const checks = yield* makeWorktreeChecks(git);
  const rules = {
    ...DEFAULT_SERVER_SETTINGS.storageCleanup,
    worktreeKeepWhen: "uncommitted-changes" as const,
  };

  const withoutSlash = (name: string) => name.replace(/\/$/, "");
  const fileMark = (root: string, name: string) =>
    fs.lstat(path.join(root, name)).pipe(
      Effect.map(
        ({ size, mtime }) => `${name}\0${size}\0${Option.getOrNull(mtime)?.getTime() ?? ""}`,
      ),
      Effect.orElseSucceed(() => name),
    );

  /** A folder's mark covers everything in it, except the objects that Git's refs name anyway. */
  const mark = Effect.fnUntraced(function* (root: string, name: string) {
    if (!name.endsWith("/")) return yield* fileMark(root, name);
    const marks: string[] = [];
    const pending = [name];
    for (let folder = pending.pop(); folder !== undefined; folder = pending.pop()) {
      const entries = yield* fs
        .readDirectoryEntries(path.join(root, folder))
        .pipe(Effect.orElseSucceed(() => []));
      marks.push(folder);
      for (const entry of entries) {
        const inside = `${folder}${entry.name}`;
        if (entry.type !== "Directory") marks.push(yield* fileMark(root, inside));
        else if (!inside.endsWith("/.git/objects")) pending.push(`${inside}/`);
      }
    }
    return `${name}\0${fileContentRevision(marks.toSorted().join("\n"))}`;
  });

  /** `nestedCheckouts` are paths of copies inside this one that are looked at on their own. */
  const inspect = Effect.fn("worktreeLoss.inspect")(function* (
    folder: string,
    nestedCheckouts: ReadonlySet<string> = new Set(),
  ) {
    if (!(yield* fs.exists(folder))) return NOTHING;
    const root = yield* checks.canonicalDirectory(folder);
    const run = (args: ReadonlyArray<string>, allowNonZeroExit = false) =>
      git
        .execute({
          operation: "worktreeLoss.inspect",
          cwd: root,
          args,
          allowNonZeroExit,
          maxOutputBytes: LIST_MAX_BYTES,
          appendTruncationMarker: true,
        })
        .pipe(
          Effect.filterOrFail(
            (result) => !result.stdoutTruncated,
            () =>
              new GitCommandError({
                operation: "worktreeLoss.inspect",
                command: `git ${args[0]}`,
                cwd: root,
                detail: "The folder copy holds too many changes to check.",
              }),
          ),
        );
    const isNested = (name: string) => nestedCheckouts.has(withoutSlash(name));

    const status = yield* run([
      "status",
      "--porcelain=v1",
      "-z",
      "--ignore-submodules=none",
      "--untracked-files=all",
    ]);
    const records = status.stdout.split("\0").filter(Boolean);
    const uncommitted: string[] = [];
    const repositories: string[] = [];
    const states: string[] = [];
    for (let i = 0; i < records.length; i++) {
      const record = records[i]!;
      const name = record.slice(3);
      if (/^[RC]|^.[RC]/.test(record)) i++;
      if (isNested(name)) continue;
      // Git lists a new folder file by file, and a repository in it as one entry.
      if (name.endsWith("/")) {
        repositories.push(name);
        continue;
      }
      uncommitted.push(name);
      states.push(`${name}\0${record.slice(0, 2)}`);
    }

    const gitlinks: Gitlink[] = [];
    const hidden = yield* checks.hiddenTrackedChanges(root, gitlinks);
    if (hidden.overflow !== null)
      return yield* new GitCommandError({
        operation: "worktreeLoss.inspect",
        command: "git ls-files",
        cwd: root,
        detail: hidden.overflow,
      });

    const local = yield* checks.localFiles(root, nestedCheckouts);
    const ignored = local.files.toSorted(
      (left, right) => Number(left.endsWith("/")) - Number(right.endsWith("/")),
    );

    const head = yield* run(["symbolic-ref", "--quiet", "HEAD"], true);
    const ref = trimAsciiWhitespace(head.stdout);
    const branch = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : null;
    const commit = yield* run(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], true);
    const count = (...excluded: ReadonlyArray<string>) =>
      commit.exitCode !== 0
        ? Effect.succeed(0)
        : run(["rev-list", "--count", "HEAD", "--not", ...excluded]).pipe(
            Effect.map((result) => Number(result.stdout.trim())),
          );
    // The branch outlives the copy, and its commits with it. A detached HEAD does not.
    const lostCommits = branch === null ? yield* count("--branches", "--tags", "--remotes") : 0;
    const unpushedCommits =
      branch === null ? 0 : yield* count("--remotes", `--exclude=${branch}`, "--branches");

    const submodules = yield* checks.submoduleRemoval(
      root,
      { ...rules, worktreeKeepWhen: "any-local-files" },
      gitlinks,
      nestedCheckouts,
    );
    const files = [...uncommitted, ...repositories, ...hidden.changed, ...ignored];
    return {
      uncommitted,
      hidden: hidden.changed,
      ignored,
      ignoredCount: local.count,
      lostCommits,
      unpushedCommits,
      submodules: submodules.reason,
      repositories,
      branch,
      marks: [
        ...states,
        ...(yield* Effect.forEach(files, (name) => mark(root, name), { concurrency: 16 })),
        // The rest of a long list is in no mark of its own.
        ...(local.count > local.files.length ? [local.revision] : []),
        ...(lostCommits > 0 ? [commit.stdout.trim()] : []),
        ...(submodules.reason === null ? [] : [submodules.reason]),
      ],
      needsForce:
        submodules.force ||
        gitlinks.some(({ repository, file }) => repository === root && nestedCheckouts.has(file)),
    } satisfies FoundLoss;
  });

  /** Files a chat wrote beside the checkouts of a task folder, where no Git looks. */
  const looseFiles = Effect.fn("worktreeLoss.looseFiles")(function* (
    root: string,
    checkouts: ReadonlySet<string>,
  ) {
    if (checkouts.has(root) || !(yield* fs.exists(root))) return NOTHING;
    const uncommitted: string[] = [];
    const pending = [""];
    while (pending.length > 0) {
      const folder = pending.pop()!;
      for (const { name, type } of yield* fs.readDirectoryEntries(path.join(root, folder))) {
        const entry = path.join(folder, name);
        if (type === "SymbolicLink" || checkouts.has(path.join(root, entry))) continue;
        if (type === "Directory") pending.push(entry);
        else uncommitted.push(entry);
      }
    }
    const marks = yield* Effect.forEach(uncommitted, (name) => mark(root, name), {
      concurrency: 16,
    });
    return { ...NOTHING, uncommitted, marks } satisfies FoundLoss;
  });

  const summarize = Effect.fn("worktreeLoss.summarize")(function* (
    found: ReadonlyArray<FoundLoss>,
  ) {
    const sum = (count: (loss: FoundLoss) => number) =>
      found.reduce((total, loss) => total + count(loss), 0);
    const marks = found.flatMap((loss, index) => loss.marks.map((entry) => `${index}\0${entry}`));
    const repositories = found.flatMap((loss) => loss.repositories);
    const loss: VcsWorktreeLoss = {
      uncommittedFiles: sum(({ uncommitted }) => uncommitted.length),
      hiddenEdits: sum(({ hidden }) => hidden.length),
      ignoredFiles: sum(({ ignoredCount }) => ignoredCount),
      ignoredNames: found.flatMap(({ ignored }) => ignored).slice(0, NAMES_SHOWN),
      lostCommits: sum(({ lostCommits }) => lostCommits),
      submoduleWork: found.some(({ submodules }) => submodules !== null),
      ...(repositories.length === 0 ? {} : { nestedRepositories: repositories }),
      branch: found.find(({ branch }) => branch !== null)?.branch ?? null,
      unpushedCommits: sum(({ unpushedCommits }) => unpushedCommits),
      seen:
        marks.length === 0
          ? null
          : Hex.encode(
              yield* digest.digest(Digest.sha256, new TextEncoder().encode(marks.join("\n"))),
            ),
    };
    return { loss, marks, needsForce: found.some(({ needsForce }) => needsForce) };
  });

  return { inspect, looseFiles, summarize };
});
