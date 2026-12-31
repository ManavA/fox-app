import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { DATABASE_SWITCH_FILE } from "@t3tools/shared/databaseSwitch";
import { DATABASE_USE_FILE, type DatabaseUse } from "@t3tools/shared/databaseUse";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import { readSafetyCopies, removeOldSafetyCopies } from "./safetyCopies.ts";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2027-03-01T12:00:00Z");
const copy = (from: number, count = 1) =>
  `statev2.before-upgrade-from-${from}${count === 1 ? "" : `-${count}`}.sqlite`;
const user = (version: string, migrationHead: number, upgradedFrom?: number) => ({
  version,
  app: `/apps/${version}`,
  migrationHead,
  openedAt: "2027-02-01T00:00:00.000Z",
  ...(upgradedFrom === undefined ? {} : { upgradedFrom }),
});
const SETTLED: DatabaseUse = { format: 1, last: user("9.0.0", 300, 250), others: [] };

const makeHome = Effect.fnUntraced(function* (use: DatabaseUse | string | null = SETTLED) {
  yield* TestClock.setTime(NOW);
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "fox-safety-copies-" });
  const file = (name: string) => path.join(directory, name);
  if (use !== null)
    yield* fs.writeFileString(
      file(DATABASE_USE_FILE),
      typeof use === "string" ? use : JSON.stringify(use),
    );
  yield* fs.writeFileString(file("statev2.sqlite"), "live");
  const dbPath = file("statev2.sqlite");
  return {
    dbPath,
    file,
    save: Effect.fnUntraced(function* (name: string, days: number, content = "1234567890") {
      yield* fs.writeFileString(file(name), content);
      yield* fs.utimes(file(name), (NOW - days * DAY) / 1000, (NOW - days * DAY) / 1000);
    }),
    clean: removeOldSafetyCopies(dbPath),
    left: fs
      .readDirectory(directory)
      .pipe(
        Effect.map((names) =>
          names.filter((name) => ![DATABASE_USE_FILE, "statev2.sqlite"].includes(name)).toSorted(),
        ),
      ),
  };
});

it.layer(NodeServices.layer)("old safety copies", (it) => {
  it.effect("keeps the newest three and removes the rest with their empty side files", () =>
    Effect.gen(function* () {
      const home = yield* makeHome();
      for (const [from, days] of [
        [250, 20],
        [240, 30],
        [230, 40],
        [220, 50],
        [210, 60],
      ] as const)
        yield* home.save(copy(from), days);
      yield* home.save(`${copy(210)}-shm`, 60);
      yield* home.save(`${copy(210)}-wal`, 60, "");
      expect(yield* readSafetyCopies(home.dbPath)).toEqual({
        count: 5,
        bytes: 50,
        oldCount: 2,
        oldBytes: 20,
      });
      yield* home.clean;
      expect(yield* home.left).toEqual([copy(230), copy(240), copy(250)]);
    }),
  );

  it.effect("keeps every copy that is younger than 14 days", () =>
    Effect.gen(function* () {
      const home = yield* makeHome();
      for (const [count, days] of [1, 2, 3, 13.9, 14.1].entries())
        yield* home.save(copy(250, count + 1), days);
      yield* home.clean;
      expect(yield* home.left).toEqual([1, 2, 3, 4].map((count) => copy(250, count)).toSorted());
    }),
  );

  const crowd = Effect.fnUntraced(function* (home: Effect.Success<ReturnType<typeof makeHome>>) {
    for (const count of [1, 2, 3]) yield* home.save(copy(299, count), 20 + count);
    for (const from of [250, 200, 150]) yield* home.save(copy(from), 400 - from);
  });
  const newest = [1, 2, 3].map((count) => copy(299, count));

  it.effect.each<{ why: string; use: DatabaseUse; kept: readonly number[] }>([
    { why: "the version in use came from it", use: SETTLED, kept: [250] },
    {
      why: "an update has not started well yet",
      use: {
        format: 1,
        last: user("8.0.0", 299),
        others: [],
        unfinished: {
          version: "9.0.0",
          app: "/apps/9",
          migrationHead: 300,
          from: 150,
          startedAt: "2027-02-01T00:00:00.000Z",
        },
      },
      kept: [150],
    },
    {
      why: "another installed Fox can open no newer one",
      use: { format: 1, last: user("9.0.0", 300), others: [user("7.0.0", 210)] },
      kept: [200],
    },
  ])("keeps the copy for a way back: $why", ({ use, kept }) =>
    Effect.gen(function* () {
      const home = yield* makeHome(use);
      yield* crowd(home);
      yield* home.clean;
      expect(yield* home.left).toEqual([...newest, ...kept.map((from) => copy(from))].toSorted());
    }),
  );

  it.effect.each([
    ["no note", null],
    ["a damaged note", "{"],
  ])("removes nothing with %s", ([, use]) =>
    Effect.gen(function* () {
      const home = yield* makeHome(use);
      yield* crowd(home);
      const before = yield* home.left;
      yield* home.clean;
      expect(yield* home.left).toEqual(before);
    }),
  );

  it.effect("removes nothing while an older copy is in use", () =>
    Effect.gen(function* () {
      const home = yield* makeHome();
      yield* crowd(home);
      yield* home.save(DATABASE_SWITCH_FILE, 0, "{}");
      const before = yield* home.left;
      yield* home.clean;
      expect(yield* home.left).toEqual(before);
    }),
  );

  it.effect("leaves files that Fox did not name, links, folders and a copy someone wrote to", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* makeHome();
      const others = [
        "statev2.before-upgrade-from-100.sqlite.bak",
        "statev2.before-upgrade-from-100-1.sqlite",
        "statev2.before-upgrade-from-100-02.sqlite",
        "statev2.before-upgrade-from-0100.sqlite",
        "statev2.before-upgrade-from-mine.sqlite",
        "old.statev2.before-upgrade-from-100.sqlite",
        "statev2xbefore-upgrade-from-100.sqlite",
        "statev2.newer-290.sqlite",
        "statev2.from-older-fox.sqlite",
        copy(100),
        `${copy(100)}-wal`,
      ];
      for (const count of [1, 2, 3]) yield* home.save(copy(250, count), 20 + count);
      for (const name of others) yield* home.save(name, 900);
      yield* fs.symlink(home.file("statev2.newer-290.sqlite"), home.file(copy(90)));
      yield* fs.makeDirectory(home.file(copy(80)));
      const before = yield* home.left;
      yield* home.clean;
      expect(yield* home.left).toEqual(before);
    }),
  );
});
