import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import { BUILD_MIGRATION_HEAD, runMigrations } from "./Migrations.ts";
import * as SqlitePersistence from "./Sqlite.ts";

const OLD = BUILD_MIGRATION_HEAD - 1;
const COPY = `statev2.before-upgrade-from-${OLD}.sqlite`;
const COPY_2 = `statev2.before-upgrade-from-${OLD}-2.sqlite`;

const makeHome = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "fox-migration-backup-" });
  const file = (name: string) => path.join(directory, name);
  const dbPath = file("statev2.sqlite");
  const query = (name: string, statement: string) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql.unsafe<{ readonly id?: number }>(statement);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: file(name) })));
  return {
    dbPath,
    file,
    query,
    head: (name: string) =>
      query(name, "SELECT MAX(migration_id) AS id FROM effect_sql_migrations").pipe(
        Effect.map((rows) => rows[0]?.id),
      ),
    makeOldDatabase: runMigrations({ toMigrationInclusive: OLD }).pipe(
      Effect.provide(NodeSqliteClient.layer({ filename: dbPath })),
    ),
    start: Effect.void.pipe(Effect.provide(SqlitePersistence.layerFromPath(dbPath))),
    copies: fs
      .readDirectory(directory)
      .pipe(
        Effect.map((names) => names.filter((name) => name.includes("before-upgrade")).toSorted()),
      ),
  };
});

it.layer(NodeServices.layer)("database copy before an upgrade", (it) => {
  it.effect("keeps the old database, with what only its write-ahead log holds", () =>
    Effect.gen(function* () {
      const home = yield* makeHome;
      yield* home.makeOldDatabase;
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`PRAGMA journal_mode = WAL`;
        yield* sql`PRAGMA wal_autocheckpoint = 0`;
        yield* sql`CREATE TABLE kept (value TEXT)`;
        yield* sql`INSERT INTO kept VALUES ('only in the log')`;
        yield* home.start;
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: home.dbPath })));

      expect(yield* home.copies).toEqual([COPY]);
      expect(yield* home.head(COPY)).toBe(OLD);
      expect(yield* home.query(COPY, "SELECT value FROM kept")).toEqual([
        { value: "only in the log" },
      ]);
      expect(yield* home.head("statev2.sqlite")).toBe(BUILD_MIGRATION_HEAD);
    }),
  );

  it.effect("makes no copy of a new database or one that needs no upgrade", () =>
    Effect.gen(function* () {
      const home = yield* makeHome;
      yield* home.start;
      yield* home.start;
      expect(yield* home.copies).toEqual([]);
    }),
  );

  it.effect("does not upgrade when the copy fails", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* makeHome;
      yield* home.makeOldDatabase;
      // Nothing can be written where the copy goes.
      yield* fs.makeDirectory(home.file(`${COPY}.partial`));

      const error = yield* Effect.flip(home.start);

      expect(error).toMatchObject({ _tag: "MigrationError", kind: "Failed" });
      expect(error.message).toContain("did not upgrade its database");
      expect(yield* home.head("statev2.sqlite")).toBe(OLD);
      yield* fs.remove(home.file(`${COPY}.partial`), { recursive: true });
      yield* home.start;
      expect(yield* home.copies).toEqual([COPY]);
    }),
  );

  it.effect("keeps every different copy and does not repeat the same one", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* makeHome;
      yield* home.makeOldDatabase;
      yield* home.start;
      const goBack = Effect.gen(function* () {
        yield* fs.remove(home.dbPath);
        yield* fs.copyFile(home.file(COPY), home.dbPath);
      });
      yield* goBack;
      yield* home.start;
      expect(yield* home.copies).toEqual([COPY]);

      yield* goBack;
      yield* home.query("statev2.sqlite", "CREATE TABLE later (value TEXT)");
      yield* home.start;
      expect(yield* home.copies).toEqual([COPY_2, COPY]);
      const later = "SELECT name FROM sqlite_schema WHERE name = 'later'";
      expect(yield* home.query(COPY, later)).toEqual([]);
      expect(yield* home.query(COPY_2, later)).toEqual([{ name: "later" }]);
    }),
  );
});
