import { expect, it } from "vite-plus/test";

import {
  formatDatabaseUse,
  formatNewerDatabase,
  parseDatabaseUse,
  parseNewerDatabase,
  withoutNewerDatabase,
  withGoodStart,
  withUpgradeStarted,
} from "./databaseUse.ts";

const start = (version: string, app: string, migrationHead: number) => ({
  version,
  app,
  migrationHead,
  openedAt: "2026-12-31T00:00:00.000Z",
});
const upgrade = (version: string, from: number) => ({
  version,
  app: "/Applications/Fox.app",
  migrationHead: 215,
  from,
  startedAt: "2026-12-31T00:00:00.000Z",
});

it.each([
  undefined,
  "",
  "{",
  "[]",
  '{"format":2}',
  '{"format":1,"others":[],"last":{"version":"<b>","app":"/x","migrationHead":1,"openedAt":""}}',
])("reads a missing or damaged note as an empty one: %s", (text) => {
  expect(parseDatabaseUse(text)).toEqual({ format: 1, others: [] });
});

it("remembers the other apps and the head from before the update", () => {
  const older = withGoodStart(parseDatabaseUse(undefined), start("0.1.18", "/old/Fox.app", 185));
  // The second start of the update resumes where the first was cut off.
  const cutOff = withUpgradeStarted(older, upgrade("2.0.0-beta.6", 185));
  const resumed = withUpgradeStarted(cutOff, upgrade("2.0.0-beta.6", 200));
  expect(resumed.unfinished?.from).toBe(185);
  const ready = withGoodStart(resumed, start("2.0.0-beta.6", "/Applications/Fox.app", 215), false);
  expect(ready.unfinished?.from).toBe(185);
  expect(ready.last?.version).toBe("2.0.0-beta.6");
  const newer = withGoodStart(ready, start("2.0.0-beta.6", "/Applications/Fox.app", 215));
  const again = withGoodStart(newer, start("2.0.0-beta.6", "/Applications/Fox.app", 215));
  expect(parseDatabaseUse(formatDatabaseUse(again))).toEqual({
    format: 1,
    last: { ...start("2.0.0-beta.6", "/Applications/Fox.app", 215), upgradedFrom: 185 },
    others: [start("0.1.18", "/old/Fox.app", 185)],
  });
});

it("finds the server's line in its output", () => {
  const newer = { databaseHead: 204, buildHead: 185, version: "2.0.0-beta.5", app: "/a b/Fox.app" };
  const output = `[1] INFO\n${formatNewerDatabase(newer)}\r\n\nERROR\n`;
  expect(parseNewerDatabase(output)).toEqual(newer);
  expect(withoutNewerDatabase(output)).toBe("[1] INFO\n\nERROR\n");
  expect(parseNewerDatabase("ERROR")).toBeUndefined();
});
