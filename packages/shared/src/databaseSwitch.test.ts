// oxlint-disable effecttsgo/node-builtin-import -- real SQLite files are the point here.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { afterEach, beforeEach, expect, it } from "vite-plus/test";

import {
  DATABASE_SWITCH_FILE,
  returnToNewerDatabase,
  useEarlierDatabase,
} from "./databaseSwitch.ts";

let directory: string;
let dbPath: string;
let copyPath: string;
const file = (name: string) => NodePath.join(directory, name);

const seed = (path: string, ...chats: ReadonlyArray<string>) => {
  using db = new NodeSqlite.DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; CREATE TABLE IF NOT EXISTS chats (title TEXT)");
  for (const chat of chats) db.prepare("INSERT INTO chats VALUES (?)").run(chat);
};
const chatsIn = (path: string) => {
  using db = new NodeSqlite.DatabaseSync(path, { readOnly: true });
  return db
    .prepare("SELECT title FROM chats")
    .all()
    .map(({ title }) => title);
};
const goBack = (returns = true) =>
  useEarlierDatabase({ dbPath, copyPath, newerHead: 204, returns });

beforeEach(() => {
  directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fox-database-switch-"));
  dbPath = file("statev2.sqlite");
  copyPath = file("statev2.before-upgrade-from-185.sqlite");
  seed(copyPath, "old");
  seed(dbPath, "old", "new");
});
afterEach(() => NodeFS.rmSync(directory, { recursive: true, force: true }));

it("uses the earlier chats and brings the newer ones back", async () => {
  const { newer } = await goBack();
  expect(chatsIn(dbPath)).toEqual(["old"]);
  expect(chatsIn(newer)).toEqual(["old", "new"]);
  seed(dbPath, "written in the older Fox");

  // The older Fox starts again and still cannot open the newer database.
  expect(await returnToNewerDatabase({ dbPath, canOpen: () => false })).toBeUndefined();
  expect(chatsIn(dbPath)).toEqual(["old", "written in the older Fox"]);

  const back = await returnToNewerDatabase({ dbPath, canOpen: (path) => path === newer });
  expect(chatsIn(dbPath)).toEqual(["old", "new"]);
  expect(chatsIn(back!.older)).toEqual(["old", "written in the older Fox"]);
  expect(chatsIn(copyPath)).toEqual(["old"]);
  expect(await returnToNewerDatabase({ dbPath, canOpen: () => true })).toBeUndefined();
});

it("leaves everything as it was while the database or the home is in use", async () => {
  const other = new NodeSqlite.DatabaseSync(dbPath);
  other.prepare("SELECT * FROM chats").all();
  await expect(goBack()).rejects.toMatchObject({ problem: "in-use" });
  other.close();

  const server = new NodeSqlite.DatabaseSync(file("server-owner.sqlite"));
  server.exec("BEGIN EXCLUSIVE");
  await expect(goBack()).rejects.toMatchObject({ problem: "in-use" });
  server.close();

  expect(chatsIn(dbPath)).toEqual(["old", "new"]);
  expect(NodeFS.readdirSync(directory).filter((name) => /newer|partial|switch/.test(name))).toEqual(
    [],
  );
});

it("changes nothing without the copy", async () => {
  NodeFS.rmSync(copyPath);
  await expect(goBack()).rejects.toMatchObject({ problem: "copy-missing" });
  expect(chatsIn(dbPath)).toEqual(["old", "new"]);
});

it("does not hide later chats behind the database of an update that never started", async () => {
  await goBack(false);
  seed(dbPath, "later");
  expect(await returnToNewerDatabase({ dbPath, canOpen: () => true })).toBeUndefined();
  expect(chatsIn(dbPath)).toEqual(["old", "later"]);
});

it("keeps the newer chats when the switch was cut off before its last step", async () => {
  NodeFS.linkSync(dbPath, file("statev2.newer-204.sqlite"));
  NodeFS.writeFileSync(
    file(DATABASE_SWITCH_FILE),
    JSON.stringify({ format: 1, newer: "statev2.newer-204.sqlite" }),
  );
  expect(await returnToNewerDatabase({ dbPath, canOpen: () => true })).toBeUndefined();
  expect(chatsIn(dbPath)).toEqual(["old", "new"]);
  expect(NodeFS.existsSync(file(DATABASE_SWITCH_FILE))).toBe(false);
});
