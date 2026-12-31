// oxlint-disable effecttsgo/node-builtin-import -- SQLite backup and disk capacity require Node APIs.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const BACKUP_DIRECTORY = "desktop-update-backups";
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

function isMissing(cause: unknown): boolean {
  return cause instanceof Error && "code" in cause && cause.code === "ENOENT";
}

function fileExists(path: string): Promise<boolean> {
  return NodeFSP.stat(path).then(
    () => true,
    (cause: unknown) => {
      if (isMissing(cause)) return false;
      throw cause;
    },
  );
}

class DesktopUpdateIoError extends Schema.TaggedError<DesktopUpdateIoError>()(
  "DesktopUpdateIoError",
  { message: Schema.String, cause: Schema.Defect() },
) {}

function updateIoError(operation: string, cause: unknown): DesktopUpdateIoError {
  const diskFull =
    cause instanceof Error &&
    (("code" in cause && cause.code === "ENOSPC") || ("errcode" in cause && cause.errcode === 13));
  return new DesktopUpdateIoError({
    message: diskFull
      ? `There is not enough free disk space to ${operation}. Free up space and try again.`
      : `Could not ${operation}. Try again or check that the app can write to its data directory.`,
    cause,
  });
}

function backupName(fromVersion: string, targetVersion: string): string {
  const versions = NodeCrypto.createHash("sha256")
    .update(`${fromVersion.length}:${fromVersion}${targetVersion}`)
    .digest("hex");
  return `statev2-${versions}.sqlite`;
}

async function requireDiskSpace(directory: string, requiredBytes: number): Promise<void> {
  const { bavail, bsize } = await NodeFSP.statfs(directory, { bigint: true });
  if (bavail * bsize < BigInt(Math.ceil(requiredBytes))) {
    throw Object.assign(new Error("The filesystem has insufficient free space."), {
      code: "ENOSPC",
    });
  }
}

export const checkDesktopUpdateDiskSpace = Effect.fn("desktop.updates.checkDiskSpace")(function* (
  directory: string,
  requiredBytes: number,
) {
  yield* Effect.tryPromise({
    try: () => requireDiskSpace(directory, requiredBytes),
    catch: (cause) => updateIoError("download the update", cause),
  });
});

export const saveDesktopUpdateBackup = Effect.fn("desktop.updates.saveBackup")(function* (
  stateDir: string,
  fromVersion: string,
  targetVersion: string,
) {
  return yield* Effect.tryPromise({
    try: async () => {
      const sourcePath = NodePath.join(stateDir, "statev2.sqlite");
      if (!(await fileExists(sourcePath))) return undefined;

      const directory = NodePath.join(stateDir, BACKUP_DIRECTORY);
      const destination = NodePath.join(directory, backupName(fromVersion, targetVersion));
      if (await fileExists(destination)) return destination;

      await NodeFSP.mkdir(directory, { recursive: true, mode: 0o700 });
      const partial = `${destination}.${NodeCrypto.randomUUID()}.partial`;
      using source = new NodeSqlite.DatabaseSync(sourcePath, { readOnly: true });
      const { bytes } = source
        .prepare("SELECT page_count * page_size AS bytes FROM pragma_page_count, pragma_page_size")
        .get() as { bytes: number };
      await requireDiskSpace(directory, bytes);
      try {
        await NodeSqlite.backup(source, partial, { rate: 10_000 });
        await NodeFSP.chmod(partial, 0o600);
        {
          using snapshot = new NodeSqlite.DatabaseSync(partial);
          snapshot.exec("PRAGMA journal_mode = DELETE");
        }
        {
          await using file = await NodeFSP.open(partial, "r+");
          await file.sync();
        }
        await NodeFSP.link(partial, destination).catch((cause: unknown) => {
          if (!(cause instanceof Error && "code" in cause && cause.code === "EEXIST")) {
            throw cause;
          }
        });
        return destination;
      } finally {
        await Promise.allSettled(
          [partial, `${partial}-wal`, `${partial}-shm`].map((file) =>
            NodeFSP.rm(file, { force: true }),
          ),
        );
      }
    },
    catch: (cause) => updateIoError("back up the database before installing the update", cause),
  });
});

export const pruneDesktopUpdateBackups = Effect.fn("desktop.updates.pruneBackups")(function* (
  stateDir: string,
  now?: number,
  confirmed?: { readonly fromVersion: string; readonly targetVersion: string },
) {
  const currentTime = now ?? (yield* Clock.currentTimeMillis);
  const cutoff = currentTime - RETENTION_MS;
  yield* Effect.tryPromise({
    try: async () => {
      const directory = NodePath.join(stateDir, BACKUP_DIRECTORY);
      const entries = await NodeFSP.readdir(directory, { withFileTypes: true }).catch(
        (cause: unknown) => {
          if (isMissing(cause)) return [];
          throw cause;
        },
      );
      const latest =
        confirmed === undefined
          ? undefined
          : backupName(confirmed.fromVersion, confirmed.targetVersion);
      const retain =
        latest !== undefined && entries.some((entry) => entry.isFile() && entry.name === latest);
      if (retain) {
        const seconds = currentTime / 1000;
        await NodeFSP.utimes(NodePath.join(directory, latest), seconds, seconds);
      }
      for (const entry of entries) {
        if (
          !entry.isFile() ||
          !/^statev2-[0-9a-f]{64}\.sqlite(?:\.[0-9a-f-]{36}\.partial)?$/.test(entry.name)
        ) {
          continue;
        }
        if (retain && entry.name === latest) continue;
        const candidate = NodePath.join(directory, entry.name);
        if (retain && entry.name.endsWith(".sqlite")) {
          await NodeFSP.rm(candidate, { force: true });
          continue;
        }
        const stat = await NodeFSP.stat(candidate).catch((cause: unknown) => {
          if (isMissing(cause)) return undefined;
          throw cause;
        });
        if (stat && stat.mtimeMs <= cutoff) {
          await NodeFSP.rm(candidate, { force: true });
        }
      }
    },
    catch: (cause) => updateIoError("remove expired update backups", cause),
  });
});
