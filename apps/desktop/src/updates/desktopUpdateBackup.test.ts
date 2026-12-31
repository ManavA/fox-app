// oxlint-disable effecttsgo/node-builtin-import -- Test fixtures exercise the real filesystem and SQLite.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  checkDesktopUpdateDiskSpace,
  pruneDesktopUpdateBackups,
  saveDesktopUpdateBackup,
} from "./desktopUpdateBackup.ts";

const testDirectory = Effect.acquireRelease(
  Effect.promise(() => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "desktop-update-"))),
  (directory) => Effect.promise(() => NodeFSP.rm(directory, { force: true, recursive: true })),
);

it.effect("publishes a standalone database and preserves it when the update is retried", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const directory = yield* testDirectory;
      using source = new NodeSqlite.DatabaseSync(NodePath.join(directory, "statev2.sqlite"));
      source.exec("PRAGMA journal_mode = WAL; CREATE TABLE messages (text TEXT);");
      source.exec("INSERT INTO messages VALUES ('committed');");

      const path = yield* saveDesktopUpdateBackup(directory, "1.0.0", "2.0.0");
      if (path === undefined) throw new Error("Expected a database backup");
      const entries = yield* Effect.promise(() => NodeFSP.readdir(NodePath.dirname(path)));
      expect(entries).toEqual([NodePath.basename(path)]);

      source.exec("UPDATE messages SET text = 'newer'");
      const retry = yield* saveDesktopUpdateBackup(directory, "1.0.0", "2.0.0");
      expect(retry).toBe(path);
      {
        using backup = new NodeSqlite.DatabaseSync(path, { readOnly: true });
        expect(backup.prepare("SELECT text FROM messages").get()).toEqual({ text: "committed" });
      }

      const other = yield* saveDesktopUpdateBackup(directory, "1.0.0", "3.0.0");
      expect(other).toBeDefined();
      expect(other).not.toBe(path);
      if (other === undefined) throw new Error("Expected another backup");
      const confirmedAt = yield* Effect.promise(() =>
        NodeFSP.stat(other).then((stat) => stat.mtimeMs + 10_000),
      );
      yield* pruneDesktopUpdateBackups(directory, confirmedAt, {
        fromVersion: "1.0.0",
        targetVersion: "3.0.0",
      });
      const retained = yield* Effect.promise(() => NodeFSP.readdir(NodePath.dirname(other)));
      expect(retained).toEqual([NodePath.basename(other)]);
      const lastHealthy = yield* Effect.promise(() =>
        NodeFSP.stat(other).then((info) => info.mtimeMs),
      );
      expect(lastHealthy).toBeCloseTo(confirmedAt);
    }),
  ),
);

it.effect("fails before download when the artifact exceeds available space", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const directory = yield* testDirectory;
      const { bavail, bsize } = yield* Effect.promise(() =>
        NodeFSP.statfs(directory, { bigint: true }),
      );
      const requiredBytes = Number(2n * (bavail + 1n) * bsize);
      const failure = yield* Effect.flip(checkDesktopUpdateDiskSpace(directory, requiredBytes));
      expect(failure.message).toContain(
        "There is not enough free disk space to download the update",
      );
    }),
  ),
);

it.effect("keeps a backup for seven days and leaves other files alone", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const directory = yield* testDirectory;
      using source = new NodeSqlite.DatabaseSync(NodePath.join(directory, "statev2.sqlite"));
      source.exec("CREATE TABLE messages (text TEXT)");
      const path = yield* saveDesktopUpdateBackup(directory, "1.0.0", "2.0.0");
      if (path === undefined) throw new Error("Expected a database backup");

      const backupDirectory = NodePath.dirname(path);
      yield* Effect.promise(() => NodeFSP.writeFile(NodePath.join(backupDirectory, "notes"), ""));
      const created = (yield* Effect.promise(() => NodeFSP.stat(path))).mtimeMs;
      yield* pruneDesktopUpdateBackups(directory, created + 6 * 86_400_000);
      const entries = yield* Effect.promise(() => NodeFSP.readdir(backupDirectory));
      expect(entries.sort()).toEqual(["notes", NodePath.basename(path)].sort());

      yield* pruneDesktopUpdateBackups(directory, created + 7 * 86_400_000);
      const remaining = yield* Effect.promise(() => NodeFSP.readdir(backupDirectory));
      expect(remaining).toEqual(["notes"]);
    }),
  ),
);
