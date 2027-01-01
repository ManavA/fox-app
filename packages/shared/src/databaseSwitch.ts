// oxlint-disable effecttsgo/node-builtin-import -- SQLite copies, links and disk capacity need Node APIs.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** Beside the database while an older copy is in use: names the newer database that was put aside. */
export const DATABASE_SWITCH_FILE = "database-switch.json";

const HOME_LOCK = "server-owner.sqlite";

const FileName = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._-]{1,200}$/));
const DatabaseSwitch = Schema.Struct({ format: Schema.Literal(1), newer: FileName });
const decodeSwitch = Schema.decodeUnknownOption(Schema.fromJsonString(DatabaseSwitch));

const DatabaseSwitchProblem = Schema.Literals(["in-use", "no-space", "copy-missing", "failed"]);
type DatabaseSwitchProblem = typeof DatabaseSwitchProblem.Type;

export class DatabaseSwitchError extends Schema.TaggedError<DatabaseSwitchError>()(
  "DatabaseSwitchError",
  { problem: DatabaseSwitchProblem, cause: Schema.Defect() },
) {
  override get message() {
    return `Could not put an earlier database in place (${this.problem}).`;
  }
}

export const isDatabaseSwitchError = Schema.is(DatabaseSwitchError);

const codeOf = (cause: unknown) =>
  cause instanceof Error && "code" in cause ? cause.code : undefined;
const sqliteCodeOf = (cause: unknown) =>
  cause instanceof Error && "errcode" in cause ? Number(cause.errcode) & 0xff : undefined;

function problemOf(cause: unknown): DatabaseSwitchProblem {
  const sqlite = sqliteCodeOf(cause);
  if (sqlite === 5 || sqlite === 6 || codeOf(cause) === "EBUSY") return "in-use";
  if (sqlite === 13 || codeOf(cause) === "ENOSPC") return "no-space";
  return "failed";
}

const syncFile = async (path: string) => {
  await using file = await NodeFSP.open(path, "r+");
  await file.sync();
};

/** Folds the write-ahead log into the main file, so that one file holds everything. */
function foldAlone(path: string) {
  using db = new NodeSqlite.DatabaseSync(path);
  // Refused while any other connection has the file open.
  db.exec("PRAGMA busy_timeout = 1000; PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT");
  const row = db.prepare("PRAGMA journal_mode = DELETE").get();
  if (row?.journal_mode !== "delete") throw new Error("The database log could not be closed.");
}

const sameFile = async (left: string, right: string) => {
  const [a, b] = await Promise.all([
    NodeFSP.stat(left, { bigint: true }),
    NodeFSP.stat(right, { bigint: true }),
  ]);
  return a.dev === b.dev && a.ino === b.ino;
};

/** Gives the file a second name that nothing had before. */
async function keepAs(path: string, name: (count: number) => string): Promise<string> {
  for (let count = 1; ; count++) {
    const kept = NodePath.join(NodePath.dirname(path), name(count));
    try {
      await NodeFSP.link(path, kept);
      return kept;
    } catch (cause) {
      if (codeOf(cause) !== "EEXIST") throw cause;
      // Left by a switch that was cut off after this step.
      if (await sameFile(path, kept)) return kept;
    }
  }
}

const numbered = (dbPath: string, label: string) => (count: number) => {
  const { name, ext } = NodePath.parse(dbPath);
  return `${name}.${label}${count === 1 ? "" : `-${count}`}${ext}`;
};

/**
 * Puts a copy from before an update in the place of the newer database, which stays under its own
 * name. With `returns`, the next Fox that can open the newer one brings it back.
 */
export async function useEarlierDatabase(input: {
  readonly dbPath: string;
  readonly copyPath: string;
  readonly newerHead: number;
  readonly returns: boolean;
}): Promise<{ readonly newer: string }> {
  const dbPath = await NodeFSP.realpath(input.dbPath).catch((cause: unknown) => {
    throw new DatabaseSwitchError({ problem: "failed", cause });
  });
  const directory = NodePath.dirname(dbPath);
  const staged = `${dbPath}.switch-partial`;
  const switchPath = NodePath.join(NodePath.dirname(input.dbPath), DATABASE_SWITCH_FILE);
  let kept: string | undefined;
  let home: NodeSqlite.DatabaseSync | undefined;
  try {
    // The lock that every server takes before it opens the database.
    home = new NodeSqlite.DatabaseSync(NodePath.join(NodePath.dirname(input.dbPath), HOME_LOCK));
    home.exec("PRAGMA busy_timeout = 1000; BEGIN EXCLUSIVE");
    const copy = await NodeFSP.stat(input.copyPath).catch((cause: unknown) => {
      throw new DatabaseSwitchError({ problem: "copy-missing", cause });
    });
    const { bavail, bsize } = await NodeFSP.statfs(directory);
    if (bavail * bsize < copy.size) {
      throw new DatabaseSwitchError({
        problem: "no-space",
        cause: "The copy does not fit on the disk.",
      });
    }
    await NodeFSP.rm(staged, { force: true });
    {
      using source = new NodeSqlite.DatabaseSync(input.copyPath, { readOnly: true });
      await NodeSqlite.backup(source, staged, { rate: 10_000 });
    }
    foldAlone(staged);
    await NodeFSP.chmod(staged, 0o600);
    await syncFile(staged);

    foldAlone(dbPath);
    kept = await keepAs(dbPath, numbered(dbPath, `newer-${input.newerHead}`));
    if (input.returns) {
      // Before the swap: a crash in between leaves a record that changes nothing.
      await NodeFSP.writeFile(
        switchPath,
        `${JSON.stringify({ format: 1, newer: NodePath.basename(kept) })}\n`,
        { mode: 0o600, flush: true },
      );
    }
    await NodeFSP.rename(staged, dbPath);
    return { newer: kept };
  } catch (cause) {
    await NodeFSP.rm(staged, { force: true }).catch(() => undefined);
    if (kept !== undefined) {
      await NodeFSP.rm(switchPath, { force: true }).catch(() => undefined);
      await NodeFSP.rm(kept, { force: true }).catch(() => undefined);
    }
    throw isDatabaseSwitchError(cause)
      ? cause
      : new DatabaseSwitchError({ problem: problemOf(cause), cause });
  } finally {
    home?.close();
  }
}

/**
 * Brings the newer database back once a Fox runs that can open it. What the older Fox wrote stays
 * under its own name. The caller owns the home.
 */
export async function returnToNewerDatabase(input: {
  readonly dbPath: string;
  readonly canOpen: (path: string) => boolean;
}): Promise<{ readonly older: string } | undefined> {
  const switchPath = NodePath.join(NodePath.dirname(input.dbPath), DATABASE_SWITCH_FILE);
  const text = await NodeFSP.readFile(switchPath, "utf8").catch(() => undefined);
  if (text === undefined) return undefined;
  const record = Option.getOrUndefined(decodeSwitch(text));
  if (record === undefined) return undefined;
  const dbPath = await NodeFSP.realpath(input.dbPath);
  const newer = NodePath.join(NodePath.dirname(dbPath), record.newer);
  const kept = await NodeFSP.stat(newer).catch(() => undefined);
  // The way back or the switch itself was cut off just before its end.
  if (kept === undefined || (await sameFile(dbPath, newer))) {
    await NodeFSP.rm(newer, { force: true });
    await NodeFSP.rm(switchPath, { force: true });
    return undefined;
  }
  if (!input.canOpen(newer)) return undefined;
  foldAlone(newer);
  foldAlone(dbPath);
  const older = await keepAs(dbPath, numbered(dbPath, "from-older-fox"));
  await NodeFSP.rename(newer, dbPath);
  await NodeFSP.rm(switchPath, { force: true });
  return { older };
}
