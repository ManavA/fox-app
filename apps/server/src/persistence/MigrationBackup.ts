// oxlint-disable effecttsgo/node-builtin-import -- the copy must come from SQLite itself.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";

const COMPARE_CHUNK_BYTES = 4 * 1024 * 1024;
const PAGES_PER_STEP = 10_000;

const megabytes = (bytes: number) => `${(bytes / 1024 ** 2).toFixed(1)} MB`;

async function sameContent(left: string, right: string): Promise<boolean> {
  await using a = await NodeFSP.open(left, "r");
  await using b = await NodeFSP.open(right, "r");
  if ((await a.stat()).size !== (await b.stat()).size) return false;
  const chunkA = Buffer.allocUnsafe(COMPARE_CHUNK_BYTES);
  const chunkB = Buffer.allocUnsafe(COMPARE_CHUNK_BYTES);
  for (let position = 0; ;) {
    const { bytesRead } = await a.read(chunkA, 0, COMPARE_CHUNK_BYTES, position);
    if (bytesRead === 0) return true;
    await b.read(chunkB, 0, bytesRead, position);
    if (!chunkA.subarray(0, bytesRead).equals(chunkB.subarray(0, bytesRead))) return false;
    position += bytesRead;
  }
}

const exists = (path: string) =>
  NodeFSP.stat(path).then(
    () => true,
    () => false,
  );

async function saveCopy(dbPath: string, version: number): Promise<string> {
  const { dir, name, ext } = NodePath.parse(dbPath);
  const copyPath = (count: number) =>
    NodePath.join(
      dir,
      `${name}.before-upgrade-from-${version}${count === 1 ? "" : `-${count}`}${ext}`,
    );
  const partial = `${copyPath(1)}.partial`;
  // Left by a start that was cut off during its copy.
  await NodeFSP.rm(partial, { force: true });
  const source = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
  try {
    const { bytes } = source
      .prepare("SELECT page_count * page_size AS bytes FROM pragma_page_count, pragma_page_size")
      .get() as { bytes: number };
    const { bavail, bsize } = await NodeFSP.statfs(dir);
    if (bavail * bsize < bytes) {
      throw new Error(
        `the copy needs ${megabytes(bytes)} and ${megabytes(bavail * bsize)} is free`,
      );
    }
    // Not VACUUM INTO: it can renumber the rows that the message search refers to.
    await NodeSqlite.backup(source, partial, { rate: PAGES_PER_STEP });
    await NodeFSP.chmod(partial, 0o600);
    let count = 1;
    for (; await exists(copyPath(count)); count++) {
      // An upgrade that fails on every start must not fill the disk with the same copy.
      if (await sameContent(partial, copyPath(count))) {
        await NodeFSP.rm(partial);
        return copyPath(count);
      }
    }
    await NodeFSP.rename(partial, copyPath(count));
    return copyPath(count);
  } catch (error) {
    await NodeFSP.rm(partial, { force: true }).catch(() => undefined);
    throw error;
  } finally {
    source.close();
  }
}

/** Keeps the database as it is now, as an older Fox cannot open it after the upgrade. */
export const saveDatabaseBeforeUpgrade = Effect.fn("saveDatabaseBeforeUpgrade")(function* (
  dbPath: string,
  version: number,
) {
  const copy = yield* Effect.tryPromise({
    try: () => saveCopy(dbPath, version),
    catch: (cause) =>
      new Migrator.MigrationError({
        kind: "Failed",
        cause,
        message: `Fox did not upgrade its database, because it could not save a copy first: ${cause instanceof Error ? cause.message : String(cause)}. Your data was not changed. Make sure that ${NodePath.dirname(dbPath)} is writable and has enough free space, then start Fox again.`,
      }),
  });
  yield* Effect.log(`Saved the database from before the upgrade: ${copy}`);
});
