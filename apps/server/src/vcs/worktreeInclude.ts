/** Files that Git ignores and a folder copy still needs, named by the project's `.worktreeinclude`. */
// oxlint-disable effecttsgo/node-builtin-import -- copy-on-write clones, exclusive creates and link targets in one place.
import * as NodeFSP from "node:fs/promises";
import type * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { GitCommandError } from "@t3tools/contracts/git";
import type { WorktreeCopyFile } from "@t3tools/contracts/worktreeSetup";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export const WORKTREE_INCLUDE_FILE = ".worktreeinclude";
/** A bigger folder is copied only after a yes, which Git keeps for this repository on this computer. */
export const LARGE_FOLDER_BYTES = 200 * 1024 * 1024;
/** In the repository's own Git configuration, which no clone takes along. */
export const COPY_LARGE_KEY = "t3.copyLarge";
const LARGE_FOLDER_ENTRIES = 200_000;
const PARALLEL = 32;
const LEFT_OUT_SHOWN = 50;
const OFFER_SHOWN = 20;
const OFFER_FILE_BYTES = 5 * 1024 * 1024;
/** What tools write again, so nobody needs it in a copy. */
const MADE_AGAIN =
  /^(?:\.DS_Store|Thumbs\.db|\.eslintcache|.+\.(?:log|tsbuildinfo|py[co]|pid|lock|tmp|swp|o|class))$/i;

export class WorktreeIncludeError extends Schema.TaggedError<WorktreeIncludeError>()(
  "WorktreeIncludeError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Could not copy the files a folder copy needs.";
  }
}

// Electron's `fs` opens `.asar` files as folders.
const fsp = (): typeof NodeFSP =>
  (process.getBuiltinModule("original-fs") as typeof NodeFS | undefined)?.promises ?? NodeFSP;

const isInside = (root: string, target: string) => {
  const relative = NodePath.relative(root, target);
  return (
    relative !== ".." && !relative.startsWith(`..${NodePath.sep}`) && !NodePath.isAbsolute(relative)
  );
};
const isMissing = (cause: unknown) => (cause as NodeJS.ErrnoException).code === "ENOENT";
const isTaken = (cause: unknown) => (cause as NodeJS.ErrnoException).code === "EEXIST";

/** Patterns of a list in a subfolder, as patterns from the top of the repository. */
export function patternsFromTop(text: string, folder: string): ReadonlyArray<string> {
  const top = folder === "" ? "" : `/${folder.replace(/([*?[\]\\])/g, "\\$1")}`;
  return text
    .replace(/^\uFEFF/, "")
    .split("\n")
    .flatMap((raw) => {
      const line = raw.replace(/\r$/, "").replace(/(?<!\\)((?:\\\\)*) +$/, "$1");
      if (line === "" || line.startsWith("#")) return [];
      if (top === "") return [line];
      const negated = line.startsWith("!");
      const pattern = negated ? line.slice(1) : line;
      const anchored = pattern.slice(0, -1).includes("/");
      const placed = anchored
        ? `${top}/${pattern.replace(/^\//, "")}`
        : `${top}/**/${pattern.replace(/^\\(?=[#!])/, "")}`;
      return [`${negated ? "!" : ""}${placed}`];
    });
}

/** A line of the list that names exactly this file or folder. */
export const exactPattern = (file: string) =>
  `/${file.replace(/([*?[\]\\])/g, "\\$1").replace(/ (?= *$)/g, "\\ ")}`;

type Git = (args: ReadonlyArray<string>, stdin?: string) => Effect.Effect<string, GitCommandError>;

const exists = (file: string) =>
  fsp()
    .access(file)
    .then(
      () => true,
      () => false,
    );

/** Looks for a list from the folder up to the top of its repository. Most projects have none, and then Git is not asked. */
export const mayHaveList = (cwd: string) =>
  Effect.promise(async () => {
    let folder = await fsp()
      .realpath(cwd)
      .catch(() => cwd);
    while (true) {
      if (await exists(NodePath.join(folder, WORKTREE_INCLUDE_FILE))) return true;
      const above = NodePath.dirname(folder);
      if (above === folder || (await exists(NodePath.join(folder, ".git")))) return false;
      folder = above;
    }
  });

/** Paths from the top of the repository. A folder ends in "/". */
export const listIncluded = Effect.fn("worktreeInclude.list")(function* (input: {
  readonly top: string;
  /** The project folder below `top`, with "/" between names. Empty for the top itself. */
  readonly folder: string;
  readonly git: Git;
}) {
  const read = (folder: string) =>
    Effect.promise(() =>
      fsp()
        .readFile(NodePath.join(input.top, folder, WORKTREE_INCLUDE_FILE), "utf8")
        .catch(() => ""),
    ).pipe(Effect.map((text) => patternsFromTop(text, folder)));
  const patterns = [
    ...(yield* read("")),
    ...(input.folder === "" ? [] : yield* read(input.folder)),
  ];
  if (patterns.length === 0) return [];
  const listed = yield* input.git([
    "ls-files",
    "-z",
    "--others",
    "--ignored",
    "--directory",
    ...patterns.map((pattern) => `--exclude=${pattern}`),
    // Installed packages hold many files, and only a list that names them wants any.
    ...(patterns.some((pattern) => pattern.includes("node_modules"))
      ? []
      : ["--", ".", ":(exclude,glob)**/node_modules/**"]),
  ]);
  if (listed === "") return [];
  // A list never brings a file that Git does not ignore: those are the person's present changes.
  const ignored = new Set(
    (yield* input.git(["check-ignore", "-z", "--stdin"], listed)).split("\0"),
  );
  const named = listed.split("\0").filter(Boolean);
  // The list can name a folder of which Git ignores only some files.
  const partly = named.filter((entry) => entry.endsWith("/") && !ignored.has(entry)).slice(0, 200);
  const within =
    partly.length === 0
      ? ""
      : yield* input.git([
          "ls-files",
          "-z",
          "--others",
          "--ignored",
          "--exclude-standard",
          "--directory",
          "--",
          ...partly.map((folder) => `:(literal)${folder}`),
        ]);
  const entries = [
    ...new Set([
      ...named.filter((entry) => ignored.has(entry)),
      ...within.split("\0").filter((entry) => entry !== "" && !partly.includes(entry)),
    ]),
  ].filter((entry) => !entry.includes("\uFFFD"));
  const folders = new Set(entries.filter((entry) => entry.endsWith("/")));
  return entries.filter((entry) => {
    for (
      let at = entry.indexOf("/");
      at >= 0 && at < entry.length - 1;
      at = entry.indexOf("/", at + 1)
    )
      if (folders.has(entry.slice(0, at + 1))) return false;
    return true;
  });
});

interface Plan {
  readonly folders: Array<{ readonly path: string; readonly mode: number }>;
  readonly files: Array<string>;
  readonly links: Array<string>;
  bytes: number;
  large: boolean;
}

/** Null for a folder that holds the checkout of another repository, which works only where it is. */
async function planEntry(top: string, entry: string, any: boolean, signal: AbortSignal) {
  const plan: Plan = { folders: [], files: [], links: [], bytes: 0, large: false };
  const waiting = [entry.replace(/\/$/, "")];
  let seen = 0;
  for (let next = waiting.pop(); next !== undefined; next = waiting.pop()) {
    signal.throwIfAborted();
    const stat = await fsp().lstat(NodePath.join(top, next));
    seen += 1;
    if (stat.isSymbolicLink()) plan.links.push(next);
    else if (stat.isFile()) {
      if (next !== entry && NodePath.posix.basename(next) === ".git") return null;
      plan.files.push(next);
      plan.bytes += stat.size;
    } else if (stat.isDirectory()) {
      plan.folders.push({ path: next, mode: stat.mode & 0o777 });
      for (const name of await fsp().readdir(NodePath.join(top, next)))
        waiting.push(`${next}/${name}`);
    }
    if (entry.endsWith("/") && (plan.bytes > LARGE_FOLDER_BYTES || seen > LARGE_FOLDER_ENTRIES)) {
      plan.large = true;
      if (!any) return plan;
    }
  }
  return plan;
}

async function inParallel<A>(items: ReadonlyArray<A>, run: (item: A) => Promise<void>) {
  const waiting = items.values();
  await Promise.all(
    Array.from({ length: Math.min(PARALLEL, items.length) }, async () => {
      for (const item of waiting) await run(item);
    }),
  );
}

/** Null when the branch put a link there that leads out of the copy. */
async function makeParent(copy: string, file: string) {
  const parent = NodePath.join(copy, NodePath.dirname(file));
  let existing = parent;
  for (;;) {
    try {
      if (!isInside(copy, await fsp().realpath(existing))) return false;
      break;
    } catch (cause) {
      if (!isMissing(cause)) throw cause;
      existing = NodePath.dirname(existing);
    }
  }
  await fsp().mkdir(parent, { recursive: true });
  return true;
}

export interface IncludedFiles {
  readonly copied: number;
  readonly leftOut: ReadonlyArray<WorktreeCopyFile>;
}

async function copyAll(
  input: {
    readonly top: string;
    readonly copy: string;
    readonly entries: ReadonlyArray<string>;
    readonly allowedLarge: ReadonlySet<string>;
  },
  signal: AbortSignal,
): Promise<IncludedFiles> {
  const fs = fsp();
  const top = await fs.realpath(input.top);
  const copy = await fs.realpath(input.copy);
  const leftOut: Array<WorktreeCopyFile> = [];
  const links: Array<string> = [];
  let copied = 0;
  // The branch's own file stays, whatever is there.
  const copyFile = async (from: string, to: string) => {
    try {
      await fs.copyFile(from, to, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
      return true;
    } catch (cause) {
      // A tool can remove its own file meanwhile, and a socket cannot be copied.
      if (isTaken(cause) || isMissing(cause)) return false;
      throw cause;
    }
  };
  for (const entry of input.entries) {
    try {
      const plan = await planEntry(top, entry, input.allowedLarge.has(entry), signal);
      if (plan === null) {
        leftOut.push({ path: entry, bytes: null });
        continue;
      }
      if (plan.large && !input.allowedLarge.has(entry)) {
        leftOut.push({ path: entry, bytes: plan.bytes });
        continue;
      }
      if (!(await makeParent(copy, entry.replace(/\/$/, "")))) {
        leftOut.push({ path: entry, bytes: null });
        continue;
      }
      // Parents come first. A link that the branch has for a folder leads elsewhere.
      const linked = new Set<string>();
      const isLinked = (file: string) => linked.has(NodePath.posix.dirname(file));
      for (const folder of plan.folders) {
        const to = NodePath.join(copy, folder.path);
        if (isLinked(folder.path)) linked.add(folder.path);
        else if ((await fs.lstat(to).catch(() => null))?.isSymbolicLink()) {
          linked.add(folder.path);
          leftOut.push({ path: `${folder.path}/`, bytes: null });
        } else await fs.mkdir(to, { recursive: true, mode: folder.mode | 0o700 });
      }
      let any = false;
      await inParallel(plan.files, async (file) => {
        if (isLinked(file)) return;
        signal.throwIfAborted();
        if (await copyFile(NodePath.join(top, file), NodePath.join(copy, file))) any = true;
      });
      links.push(...plan.links.filter((link) => !isLinked(link)));
      if (any) copied += 1;
    } catch (cause) {
      signal.throwIfAborted();
      if (!isMissing(cause)) leftOut.push({ path: entry, bytes: null });
    }
  }
  // Last, so that a link finds what this copy brought. One that leads to another link waits for it.
  const placeLink = async (link: string, mayWait: boolean) => {
    signal.throwIfAborted();
    const from = NodePath.join(top, link);
    const to = NodePath.join(copy, link);
    try {
      if (!(await makeParent(copy, link))) return true;
      const text = await fs.readlink(from);
      const target = NodePath.resolve(NodePath.dirname(from), text);
      const stat = await fs.stat(from).catch(() => null);
      if (isInside(top, target)) {
        const there = NodePath.join(copy, NodePath.relative(top, target));
        if (stat === null || (await fs.stat(there).catch(() => null)) !== null) {
          await fs.symlink(
            NodePath.isAbsolute(text) ? there : text,
            to,
            stat?.isDirectory() ? "junction" : "file",
          );
          if (input.entries.includes(link)) copied += 1;
          return true;
        }
        if (mayWait) return false;
      }
      // A linked folder would be shared with the project, so only a file's content comes along.
      if (stat?.isFile()) {
        if ((await copyFile(from, to)) && input.entries.includes(link)) copied += 1;
      } else if (stat !== null) leftOut.push({ path: link, bytes: null });
    } catch (cause) {
      if (!isTaken(cause) && !isMissing(cause)) leftOut.push({ path: link, bytes: null });
    }
    return true;
  };
  let waiting: ReadonlyArray<string> = links;
  for (let mayWait = true; waiting.length > 0;) {
    const later: Array<string> = [];
    for (const link of waiting) if (!(await placeLink(link, mayWait))) later.push(link);
    mayWait = later.length < waiting.length;
    waiting = later;
  }
  return { copied, leftOut: leftOut.slice(0, LEFT_OUT_SHOWN) };
}

export const copyIncluded = (input: Parameters<typeof copyAll>[0]) =>
  Effect.tryPromise({
    try: (signal) => copyAll(input, signal),
    catch: (cause) => new WorktreeIncludeError({ cause }),
  });

/** Small ignored files at the top of the project and in its plain folders, which its list lacks. */
export const findOffer = Effect.fn("worktreeInclude.findOffer")(function* (input: {
  readonly top: string;
  readonly folder: string;
  readonly git: Git;
}) {
  const listed = yield* input.git([
    "ls-files",
    "-z",
    "--others",
    "--ignored",
    "--exclude-standard",
    "--directory",
    "--",
    input.folder === "" ? "." : `:(literal)${input.folder}`,
    ":(exclude,glob)**/node_modules/**",
  ]);
  const present = new Set(yield* listIncluded(input));
  const start = input.folder === "" ? 0 : input.folder.length + 1;
  const names = listed
    .split("\0")
    .filter(
      (file) =>
        file !== "" &&
        !file.endsWith("/") &&
        !present.has(file) &&
        !/[\n\r\uFFFD]/.test(file) &&
        file.slice(start).split("/").length <= 2 &&
        !MADE_AGAIN.test(NodePath.posix.basename(file)),
    )
    .toSorted((a, b) => a.split("/").length - b.split("/").length || (a < b ? -1 : 1));
  const offer: Array<WorktreeCopyFile> = [];
  for (const file of names) {
    if (offer.length === OFFER_SHOWN) break;
    const stat = yield* Effect.promise(() =>
      fsp()
        .stat(NodePath.join(input.top, file))
        .catch(() => null),
    );
    if (stat?.isFile() && stat.size <= OFFER_FILE_BYTES)
      offer.push({ path: file, bytes: stat.size });
  }
  return offer;
});

/** Adds lines to the project's list. What is there stays as it is. */
export const addToList = (projectRoot: string, files: ReadonlyArray<string>) =>
  Effect.tryPromise({
    try: async () => {
      const list = NodePath.join(projectRoot, WORKTREE_INCLUDE_FILE);
      const text = await fsp()
        .readFile(list, "utf8")
        .catch((cause: unknown) => {
          if (isMissing(cause)) return "";
          throw cause;
        });
      const end = text.includes("\r\n") ? "\r\n" : "\n";
      const present = new Set(text.split(/\r?\n/));
      const lines = files.map(exactPattern).filter((line) => !present.has(line));
      if (lines.length === 0) return;
      const start = text === "" || text.endsWith("\n") ? "" : end;
      await fsp().appendFile(list, `${start}${lines.join(end)}${end}`);
    },
    catch: (cause) => new WorktreeIncludeError({ cause }),
  });
