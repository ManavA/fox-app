// oxlint-disable effecttsgo/node-builtin-import -- read synchronously where a start is refused.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { SERVER_EXIT_CODE_INCOMPATIBLE_DATABASE } from "@t3tools/contracts/desktopBootstrap";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import {
  DATABASE_USE_FILE,
  formatDatabaseUse,
  type NewerDatabase,
  newerDatabaseMessage,
  parseDatabaseUse,
  withGoodStart,
  withUpgradeStarted,
} from "@t3tools/shared/databaseUse";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Runtime from "effect/Runtime";
import * as CliError from "effect/cli/CliError";
import * as Migrator from "effect/sql/Migrator";

import packageJson from "../../package.json" with { type: "json" };
import { recordedMigrations } from "./recordedMigrations.ts";

const MAX_NOTE_BYTES = 64 * 1024;

const notePath = (dbPath: string) => NodePath.join(NodePath.dirname(dbPath), DATABASE_USE_FILE);

function readNote(dbPath: string) {
  try {
    const path = notePath(dbPath);
    if (NodeFS.statSync(path).size > MAX_NOTE_BYTES) return parseDatabaseUse(undefined);
    return parseDatabaseUse(NodeFS.readFileSync(path, "utf8"));
  } catch {
    return parseDatabaseUse(undefined);
  }
}

/** The app that a person would open: the macOS bundle, the AppImage or the program itself. */
const appPlace = Effect.gen(function* () {
  const environment = yield* HostProcess.Environment;
  const executable = yield* HostProcess.ExecutablePath;
  return (
    /^(.+?\.app)\/Contents\//.exec(executable)?.[1] ?? (environment.APPIMAGE?.trim() || executable)
  );
});

const isoNow = Effect.map(DateTime.now, DateTime.formatIso);

/** Notes a good start. The note helps an older Fox later, so its failure never matters now. */
export const noteGoodStart = Effect.fn("databaseUse.noteGoodStart")(
  function* (dbPath: string, migrationHead: number, settled = true) {
    const user = {
      version: packageJson.version,
      app: yield* appPlace,
      migrationHead,
      openedAt: yield* isoNow,
    };
    const use = withGoodStart(readNote(dbPath), user, settled);
    yield* writeFileStringAtomically({
      filePath: notePath(dbPath),
      contents: formatDatabaseUse(use),
    });
  },
  Effect.ignoreCause({ log: true }),
);

/** Until then the desktop app counts a stop as a failed start. */
const STABLE_RUN = "30 seconds";

/** For a server: an update counts as finished only once the server has kept running. */
export const noteStart = (
  dbPath: string,
  migrationHead: number,
  onReadyNoted: Effect.Effect<unknown> = Effect.void,
) =>
  noteGoodStart(dbPath, migrationHead, false).pipe(
    Effect.andThen(onReadyNoted),
    Effect.andThen(Effect.sleep(STABLE_RUN)),
    Effect.andThen(noteGoodStart(dbPath, migrationHead)),
  );

export const noteUpgradeStarted = Effect.fn("databaseUse.noteUpgradeStarted")(
  function* (dbPath: string, from: number, migrationHead: number) {
    const use = withUpgradeStarted(readNote(dbPath), {
      version: packageJson.version,
      app: yield* appPlace,
      migrationHead,
      from,
      startedAt: yield* isoNow,
    });
    yield* writeFileStringAtomically({
      filePath: notePath(dbPath),
      contents: formatDatabaseUse(use),
    });
  },
  Effect.ignoreCause({ log: true }),
);

const COPY_NAME = /\.before-upgrade-from-\d+(?:-\d+)?\.sqlite$/;

function newestCopy(dbPath: string, canOpen: (path: string) => boolean): NewerDatabase["copy"] {
  try {
    const directory = NodePath.dirname(dbPath);
    const { name } = NodePath.parse(dbPath);
    const copies = NodeFS.readdirSync(directory)
      .filter((entry) => entry.startsWith(`${name}.`) && COPY_NAME.test(entry))
      .map((entry) => NodePath.join(directory, entry))
      .map((path) => ({ path, savedAt: NodeFS.statSync(path).mtimeMs }))
      .toSorted((a, b) => b.savedAt - a.savedAt);
    const copy = copies.find(({ path }) => canOpen(path));
    return (
      copy && { path: copy.path, savedAt: DateTime.formatIso(DateTime.makeUnsafe(copy.savedAt)) }
    );
  } catch {
    return undefined;
  }
}

export function describeNewerDatabase(input: {
  readonly dbPath: string;
  readonly databaseStep: { readonly id: number; readonly name: string };
  readonly buildHead: number;
  readonly thisVersion: string;
  readonly canOpen: (history: ReturnType<typeof recordedMigrations>) => boolean;
}): NewerDatabase {
  const { dbPath, databaseStep, buildHead, thisVersion } = input;
  const { last, unfinished } = readNote(dbPath);
  const failed =
    unfinished !== undefined &&
    unfinished.version !== last?.version &&
    compareSemverVersions(unfinished.version, thisVersion) > 0;
  // The last Fox may be one that knows as little as this one, when the newer one left no note.
  const user = failed ? unfinished : last && last.migrationHead > buildHead ? last : undefined;
  const copy = newestCopy(dbPath, (path) => input.canOpen(recordedMigrations(path)));
  return {
    databaseHead: databaseStep.id,
    databaseStep: databaseStep.name,
    buildHead,
    ...(user === undefined ? {} : { version: user.version, app: user.app }),
    ...(failed ? { failed } : {}),
    ...(copy === undefined ? {} : { copy }),
  };
}

/** Stays a MigrationError of a state that no retry can change. */
export class NewerDatabaseError extends Migrator.MigrationError {
  readonly newer: NewerDatabase;
  override readonly [Runtime.errorExitCode] = SERVER_EXIT_CODE_INCOMPATIBLE_DATABASE;

  constructor(newer: NewerDatabase) {
    super({ kind: "BadState", message: newerDatabaseMessage(newer, packageJson.version) });
    this.newer = newer;
  }

  override get [CliError.userMessage]() {
    return this.message;
  }
}
