import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { useEarlierDatabase } from "@t3tools/shared/databaseSwitch";
import { parseDatabaseUse } from "@t3tools/shared/databaseUse";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { NewerDatabaseError, noteStart, noteUpgradeStarted } from "./databaseUse.ts";
import { BUILD_MIGRATION_HEAD, runMigrations } from "./Migrations.ts";
import { bringBackNewerDatabase } from "./newerDatabase.ts";
import * as SqlitePersistence from "./Sqlite.ts";

const HEAD = BUILD_MIGRATION_HEAD;
const OLD = HEAD - 1;

const makeHome = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "fox-database-use-" });
  const file = (name: string) => path.join(directory, name);
  const dbPath = file("statev2.sqlite");
  const query = (statement: string) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql.unsafe(statement);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
  const start = Effect.void.pipe(Effect.provide(SqlitePersistence.layerFromPath(dbPath)));
  yield* runMigrations({ toMigrationInclusive: OLD }).pipe(
    Effect.provide(NodeSqliteClient.layer({ filename: dbPath })),
  );
  yield* start;
  // What a later Fox leaves behind.
  yield* query(
    `INSERT INTO effect_sql_migrations (migration_id, name) VALUES (${HEAD + 5}, 'FromLater')`,
  );
  return {
    dbPath,
    file,
    query,
    start,
    note: (value: unknown) => fs.writeFileString(file("last-used-by.json"), JSON.stringify(value)),
    refusal: Effect.flip(start).pipe(
      Effect.filterOrElse(
        (error) => error instanceof NewerDatabaseError,
        (error) => Effect.die(error),
      ),
    ),
  };
});
const later = {
  version: "99.0.0",
  app: "/Applications/Fox.app",
  migrationHead: HEAD + 5,
  openedAt: "2026-12-31T00:00:00.000Z",
};

it.layer(NodeServices.layer)("the note of a start", (it) => {
  it.effect("keeps an update unfinished until the server has run for a while", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "fox-database-note-" });
      const note = Effect.map(fs.readFileString(`${directory}/last-used-by.json`), (text) =>
        parseDatabaseUse(text),
      );
      const dbPath = `${directory}/statev2.sqlite`;
      yield* noteUpgradeStarted(dbPath, OLD, HEAD);
      const ready = yield* Deferred.make<void>();
      const noting = yield* noteStart(dbPath, HEAD, Deferred.succeed(ready, undefined)).pipe(
        Effect.forkScoped,
      );
      yield* Deferred.await(ready);
      expect(yield* note).toMatchObject({
        last: { migrationHead: HEAD, upgradedFrom: OLD },
        unfinished: { from: OLD },
      });
      yield* TestClock.adjust("30 seconds");
      yield* Fiber.join(noting);
      const settled = yield* note;
      expect(settled.last?.upgradedFrom).toBe(OLD);
      expect(settled.unfinished).toBeUndefined();
    }),
  );
});

it.layer(NodeServices.layer)("data from a newer Fox", (it) => {
  it.effect("names the Fox from the note and the copy that this one can open", () =>
    Effect.gen(function* () {
      const home = yield* makeHome;
      yield* home.note({ format: 1, last: later, others: [] });
      const { newer, message } = yield* home.refusal;
      expect(message).toContain("Your chats were last opened with Fox 99.0.0.");
      expect(message).toContain("Your chats are safe.");
      expect(newer).toMatchObject({
        databaseHead: HEAD + 5,
        buildHead: HEAD,
        version: "99.0.0",
        copy: { path: home.file(`statev2.before-upgrade-from-${OLD}.sqlite`) },
      });
    }),
  );

  it.effect("says a newer Fox when the note is damaged, and offers no copy that is gone", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* makeHome;
      yield* fs.writeFileString(home.file("last-used-by.json"), "{");
      yield* fs.remove(home.file(`statev2.before-upgrade-from-${OLD}.sqlite`));
      const { newer, message } = yield* home.refusal;
      expect(message).toContain("last opened with a newer Fox.");
      expect(newer).toEqual({
        databaseHead: HEAD + 5,
        databaseStep: "FromLater",
        buildHead: HEAD,
      });
    }),
  );

  it.effect("names the version that changed the data and never started", () =>
    Effect.gen(function* () {
      const home = yield* makeHome;
      const { version, app, migrationHead, openedAt } = later;
      yield* home.note({
        format: 1,
        others: [],
        unfinished: { version, app, migrationHead, from: OLD, startedAt: openedAt },
      });
      const { newer, message } = yield* home.refusal;
      expect(newer.failed).toBe(true);
      expect(message).toContain("Fox 99.0.0 did not finish its start.");
    }),
  );

  it.effect("does not call a version failed that was ready and quit soon after", () =>
    Effect.gen(function* () {
      const home = yield* makeHome;
      const { version, app, migrationHead, openedAt } = later;
      yield* home.note({
        format: 1,
        last: later,
        others: [],
        unfinished: { version, app, migrationHead, from: OLD, startedAt: openedAt },
      });
      expect((yield* home.refusal).newer.failed).toBeUndefined();
    }),
  );

  it.effect("opens the copy, and a Fox that knows the newer data brings it back", () =>
    Effect.gen(function* () {
      const home = yield* makeHome;
      yield* home.query("CREATE TABLE newer_chats (title TEXT)");
      const { newer } = yield* home.refusal;
      yield* Effect.promise(() =>
        useEarlierDatabase({
          dbPath: home.dbPath,
          copyPath: newer.copy!.path,
          newerHead: newer.databaseHead,
          returns: true,
        }),
      );
      yield* bringBackNewerDatabase(home.dbPath);
      yield* home.start;
      const tables = "SELECT name FROM sqlite_schema WHERE name = 'newer_chats'";
      expect(yield* home.query(tables)).toEqual([]);

      // This build stands in for the later one once the data has no step that it does not know.
      const kept = home.file(`statev2.newer-${HEAD + 5}.sqlite`);
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id = ${HEAD + 5}`;
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: kept })));
      yield* bringBackNewerDatabase(home.dbPath);
      yield* home.start;
      expect(yield* home.query(tables)).toEqual([{ name: "newer_chats" }]);
    }),
  );
});
