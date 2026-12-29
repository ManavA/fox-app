// oxlint-disable effecttsgo/node-builtin-import -- needs O_NONBLOCK, fstat and a folder's change time, which FileSystem does not offer
/**
 * Reads files and folders that an agent can replace at any moment. A named pipe in place of a file
 * would block a plain read for ever, and a folder can become a link between two looks.
 */
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";

import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export class AgentFileError extends Schema.TaggedError<AgentFileError>()("AgentFileError", {
  file: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `Could not read ${this.file}.`;
  }
}

const attempt = <A>(file: string, read: () => Promise<A>) =>
  Effect.tryPromise({ try: read, catch: (cause) => new AgentFileError({ file, cause }) });

// Windows has neither of the last two.
const { O_RDONLY, O_NONBLOCK, O_NOFOLLOW } = NodeFS.constants;

/** The contents of a regular file of at most `maxBytes`; anything else fails at once. */
export const readRegularFile = (
  file: string,
  options: { readonly maxBytes: number; readonly followLink?: boolean },
) =>
  attempt(file, async () => {
    const handle = await NodeFSP.open(
      file,
      O_RDONLY | (O_NONBLOCK ?? 0) | (options.followLink ? 0 : (O_NOFOLLOW ?? 0)),
    );
    try {
      const info = await handle.stat();
      if (!info.isFile()) throw new Error("Not a regular file.");
      if (info.size > options.maxBytes) throw new Error("The file is too large.");
      const contents = Buffer.alloc(info.size);
      let length = 0;
      while (length < contents.length) {
        const { bytesRead } = await handle.read(contents, length, contents.length - length, length);
        if (bytesRead === 0) break;
        length += bytesRead;
      }
      return contents.subarray(0, length);
    } finally {
      await handle.close();
    }
  });

/** A small Git text file, such as `.git` or `.gitmodules`. Git reads neither beyond this size. */
export const readGitText = (file: string) =>
  readRegularFile(file, { maxBytes: 1024 * 1024, followLink: true }).pipe(
    Effect.map((contents) => contents.toString("utf8")),
  );

/** Whether something other than a regular file is at `file`. */
export const isIrregular = (file: string) =>
  attempt(file, () => NodeFSP.lstat(file)).pipe(
    Effect.map((info) => !info.isFile()),
    Effect.orElseSucceed(() => false),
  );

/** Whether a named pipe or the like is at `file`: Git waits on one until it is stopped. */
export const isPipe = (file: string) =>
  attempt(file, () => NodeFSP.lstat(file)).pipe(
    Effect.map((info) => !info.isFile() && !info.isDirectory() && !info.isSymbolicLink()),
    Effect.orElseSucceed(() => false),
  );

export interface FolderStamp {
  readonly folder: string;
  readonly dev: bigint;
  readonly ino: bigint;
  /** Renaming the folder sets it, and no program can set it back. */
  readonly changedAt: bigint;
}

// File systems count time in ticks of up to 10 ms, so a rename in the same tick would not show.
const TICK_NS = 20_000_000n;

const stamp = (folder: string) =>
  attempt(folder, async (): Promise<FolderStamp> => {
    const info = await NodeFSP.lstat(folder, { bigint: true });
    if (!info.isDirectory()) throw new Error("Not a folder.");
    return { folder, dev: info.dev, ino: info.ino, changedAt: info.ctimeNs };
  });

/** What `isSameFolder` compares with later. Fails for a link and for a folder changing right now. */
export const stampFolder = Effect.fn("AgentFiles.stampFolder")(function* (folder: string) {
  const now = yield* stamp(folder);
  const age = BigInt(yield* Clock.currentTimeMillis) * 1_000_000n - now.changedAt;
  if (age > -TICK_NS && age < TICK_NS) {
    return yield* new AgentFileError({ file: folder, cause: "The folder is changing." });
  }
  return now;
});

/** Whether the folder stayed where it was, even if something else took its place for a moment. */
export const isSameFolder = (before: FolderStamp) =>
  stamp(before.folder).pipe(
    Effect.map(
      (now) =>
        now.dev === before.dev && now.ino === before.ino && now.changedAt === before.changedAt,
    ),
    Effect.orElseSucceed(() => false),
  );

/** As `isSameFolder`, for a folder Fox itself just wrote in, which changes its time as well. */
export const isSamePlace = (before: FolderStamp) =>
  stamp(before.folder).pipe(
    Effect.map((now) => now.dev === before.dev && now.ino === before.ino),
    Effect.orElseSucceed(() => false),
  );
