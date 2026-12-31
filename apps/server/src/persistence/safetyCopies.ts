// oxlint-disable effecttsgo/node-builtin-import -- directory entries must tell links from files.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { SafetyCopiesError, type SafetyCopies } from "@t3tools/contracts/settings";
import { DATABASE_SWITCH_FILE } from "@t3tools/shared/databaseSwitch";
import { DATABASE_USE_FILE, parseDatabaseUse, type DatabaseUse } from "@t3tools/shared/databaseUse";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

const KEEP_NEWEST = 3;
const KEEP_MS = 14 * 24 * 60 * 60 * 1000;
/** The names that `MigrationBackup` gives, without the name of the database. */
const COPY_NAME = /^\.before-upgrade-from-(0|[1-9]\d*)(?:-(?:[2-9]|[1-9]\d+))?\.sqlite$/;

interface SafetyCopy {
  readonly path: string;
  readonly from: number;
  readonly bytes: number;
  readonly savedAt: number;
  /** Someone opened the copy and wrote to it, so it is no longer only a copy. */
  readonly changed: boolean;
}

const readText = (path: string) => NodeFSP.readFile(path, "utf8").catch(() => undefined);
const sizeOf = (path: string) =>
  NodeFSP.stat(path).then(
    ({ size }) => size,
    () => 0,
  );

async function listCopies(dbPath: string): Promise<readonly SafetyCopy[]> {
  const { dir, name } = NodePath.parse(dbPath);
  const copies: SafetyCopy[] = [];
  for (const entry of await NodeFSP.readdir(dir, { withFileTypes: true })) {
    const from = entry.name.startsWith(name) && COPY_NAME.exec(entry.name.slice(name.length))?.[1];
    if (!from || !entry.isFile()) continue;
    const path = NodePath.join(dir, entry.name);
    const { size, mtimeMs } = await NodeFSP.stat(path);
    copies.push({
      path,
      from: Number(from),
      bytes: size,
      savedAt: mtimeMs,
      changed: (await sizeOf(`${path}-wal`)) > 0,
    });
  }
  return copies.toSorted((left, right) => right.savedAt - left.savedAt);
}

/** The copies that a Fox named in the note would go back to. */
function copiesForWaysBack(copies: readonly SafetyCopy[], use: DatabaseUse) {
  const { last, others, unfinished } = use;
  return new Set([
    ...copies.filter(({ from }) => from === unfinished?.from),
    copies.find(({ from }) => from === last?.upgradedFrom),
    ...others.map(({ migrationHead }) => copies.find(({ from }) => from <= migrationHead)),
  ]);
}

async function readCopies(dbPath: string, now: number) {
  const directory = NodePath.dirname(dbPath);
  const copies = await listCopies(dbPath);
  const use = parseDatabaseUse(await readText(NodePath.join(directory, DATABASE_USE_FILE)));
  const switched = await readText(NodePath.join(directory, DATABASE_SWITCH_FILE));
  // Without the note nothing tells which copies are needed. After a switch an older Fox uses one.
  if (use.last === undefined || switched !== undefined) return { copies, old: [] };
  const needed = copiesForWaysBack(copies, use);
  return {
    copies,
    old: copies
      .slice(KEEP_NEWEST)
      .filter((copy) => now - copy.savedAt >= KEEP_MS && !copy.changed && !needed.has(copy)),
  };
}

const totalBytes = (copies: readonly SafetyCopy[]) =>
  copies.reduce((total, { bytes }) => total + bytes, 0);

const failed = (cause: unknown) =>
  new SafetyCopiesError({ reason: cause instanceof Error ? cause.message : String(cause) });

export const readSafetyCopies = Effect.fn("safetyCopies.read")(function* (dbPath: string) {
  const now = yield* Clock.currentTimeMillis;
  const { copies, old } = yield* Effect.tryPromise({
    try: () => readCopies(dbPath, now),
    catch: failed,
  });
  return {
    count: copies.length,
    bytes: totalBytes(copies),
    oldCount: old.length,
    oldBytes: totalBytes(old),
  } satisfies SafetyCopies;
});

/** Removes the copies from before updates that no way back needs. The caller owns the home. */
export const removeOldSafetyCopies = Effect.fn("safetyCopies.removeOld")(function* (
  dbPath: string,
) {
  const now = yield* Clock.currentTimeMillis;
  const removed = yield* Effect.tryPromise({
    try: async () => {
      const { old } = await readCopies(dbPath, now);
      for (const { path } of old) {
        await NodeFSP.rm(path, { force: true });
        for (const suffix of ["-wal", "-shm"])
          await NodeFSP.rm(`${path}${suffix}`, { force: true });
      }
      return old;
    },
    catch: failed,
  });
  if (removed.length > 0)
    yield* Effect.logInfo("Removed old copies of the database", {
      copies: removed.map(({ path }) => NodePath.basename(path)),
      bytes: totalBytes(removed),
    });
});
