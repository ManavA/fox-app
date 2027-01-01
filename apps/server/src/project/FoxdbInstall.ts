// oxlint-disable-next-line effecttsgo/node-builtin-import -- Hashes large files as a stream.
import * as NodeCrypto from "node:crypto";
import * as NodeSqlite from "node:sqlite";

import type { DisconnectedFolder } from "@t3tools/contracts/filesystem";
import type { FoxdbSelection } from "@t3tools/contracts/rpc";
import { stripAppImageRuntimeEnv } from "@t3tools/shared/appImageRuntimeEnv";
import { findDisconnectedFolder } from "@t3tools/shared/disconnectedFolder";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { compareSemverVersions } from "@t3tools/shared/semver";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { inAppSandbox } from "../appSandbox.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as Foxdb from "./Foxdb.ts";
import { pinPath } from "../process/PinnedPath.ts";

const EXECUTABLES = ["fox", "foxd"] as const;
const storeFiles = new Set(["fox.db", "fox.db-wal", "fox.db-shm", "fox.db.migrate.lock"]);

// The CLI has no store-wide emptiness check. Keep the store when its contents cannot be read.
function hasStoreData(database: string): boolean {
  using db = new NodeSqlite.DatabaseSync(database, { readOnly: true });
  db.exec("BEGIN");
  const tables = db
    .prepare("SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table'")
    .all();
  return tables.some(({ name }) => {
    if (typeof name !== "string" || name.startsWith("sqlite_")) return false;
    const table = '"' + name.replaceAll('"', '""') + '"';
    const predicate =
      name === "meta"
        ? " WHERE k NOT IN ('generation', 'agent_seq', 'range_max')"
        : name === "node"
          ? " WHERE key <> '~range'"
          : "";
    return db.prepare(`SELECT 1 FROM ${table}${predicate} LIMIT 1`).get() !== undefined;
  });
}

/**
 * Marks a backup of nothing but files that Fox itself had installed, which Fox may delete. Holds
 * their hashes: it is the install record of that time.
 */
const BACKUP_MARKER = "made-by-fox-app";

/** What Fox itself last put in foxdb's folder. */
const InstallRecord = Schema.fromJsonString(
  Schema.Struct({
    /** When the bundle was packaged, in milliseconds. */
    packaged: Schema.Number,
    /** SHA-256 of each file. */
    fox: Schema.String,
    foxd: Schema.String,
    skill: Schema.String,
  }),
);
const encodeRecord = Schema.encodeEffect(InstallRecord);
const decodeRecord = Schema.decodeUnknownEffect(InstallRecord);

export class FoxdbUpdateFailure extends Schema.TaggedError<FoxdbUpdateFailure>()(
  "FoxdbUpdateFailure",
  {
    directory: Schema.String,
    detail: Schema.optionalKey(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return (
      this.detail ??
      `Could not replace foxdb in ${this.directory}. Check that your user may write there, then try again.`
    );
  }
}

export interface FoxdbInstallShape {
  readonly current: Effect.Effect<FoxdbSelection>;
  /** Replaces every other copy that is not newer with the bundled one and keeps the old files in `backup`. */
  readonly update: Effect.Effect<{ readonly backup?: string }, FoxdbUpdateFailure>;
}

/** Undefined on a server that has no bundled foxdb. */
export const FoxdbInstall = Context.Reference<FoxdbInstallShape | undefined>(
  "t3/project/FoxdbInstall",
  { defaultValue: () => undefined },
);

/** Stands in when `make` failed, so clients do not take the server for one without a copy. */
export const unavailable: FoxdbInstallShape = {
  current: Effect.succeed({ source: "none", store: "shared", version: null, outdated: null }),
  update: Effect.fail(new FoxdbUpdateFailure({ directory: "this computer" })),
};

/** `<resources>/foxdb` of the desktop app whose archive this server runs from. */
export const bundledDirectory = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const resources = /^(.*)[\\/]app\.asar[\\/]/.exec(import.meta.dirname)?.[1];
  const environment = yield* HostProcess.Environment;
  const directory =
    environment.T3CODE_BUNDLED_FOXDB_DIR ??
    (resources === undefined ? undefined : path.join(resources, "foxdb"));
  if (directory === undefined || !path.isAbsolute(directory)) return undefined;
  return inAppSandbox(environment) || (yield* fs.exists(path.join(directory, "fox")))
    ? directory
    : undefined;
}).pipe(Effect.orElseSucceed(() => undefined));

const shellWord = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/**
 * Puts the newer of the bundled and the installed foxdb first on PATH, for this server, its agents
 * and its terminals. That folder's path never changes, so a saved MCP entry follows a later choice.
 * The bundled copy runs where it is, except from an AppImage, whose files vanish when it quits.
 */
export const make = Effect.fn("FoxdbInstall.make")(function* ({
  stateDir,
  bundle,
}: {
  readonly stateDir: string;
  readonly bundle: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner.ProcessRunner;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const resolve = yield* SpawnExecutableResolution;
  const platform = yield* HostProcess.Platform;
  const env = yield* HostProcess.Environment;
  const cwd = yield* HostProcess.WorkingDirectory;
  const own = path.join(stateDir, "foxdb");
  const [active, copy, separateStore] = ["bin", "app", "store"].map((name) =>
    path.join(own, name),
  ) as [string, string, string];
  const defaultHome = path.join(yield* HostProcess.HomeDirectory, ".foxdb");
  const configuredHome = path.resolve(cwd, env.FOXDB_HOME ?? defaultHome);
  const home = configuredHome === separateStore ? defaultHome : configuredHome;
  const homeBin = path.join(home, "bin");
  const skillFile = path.join(home, "skill/SKILL.md");
  const recordFile = path.join(home, "fox-app.json");
  const storeHome = (store: FoxdbSelection["store"]) =>
    store === "separate" ? separateStore : home;
  const searchPath = (env.PATH ?? "")
    .split(":")
    .filter((directory) => directory !== active)
    .join(":");

  const find = (name: string) =>
    Effect.promise(async () => resolve(name, platform, { ...env, PATH: searchPath })).pipe(
      Effect.catchCause(() => Effect.undefined),
    );
  const run = (command: string, args: ReadonlyArray<string>, directory = home, stdin?: string) =>
    runner
      .run({
        command,
        args,
        cwd: stateDir,
        env: {
          ...env,
          FOXDB_HOME: directory,
          ...(stdin === undefined ? {} : { FOXDB_NO_GLOBAL: "1" }),
        },
        ...(stdin === undefined ? {} : { stdin }),
        timeout: "5 seconds",
        maxOutputBytes: stdin === undefined ? 65_536 : 262_144,
        outputMode: "truncate",
      })
      .pipe(
        Effect.map((result) => (result.code === 0 ? result.stdout : undefined)),
        Effect.orElseSucceed(() => undefined),
      );
  const keepSeparateStore = Effect.gen(function* () {
    const entries = yield* fs.readDirectory(separateStore).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed([] as ReadonlyArray<string>),
      ),
    );
    for (const entry of entries) {
      if (storeFiles.has(entry) || entry === "foxd.sock") continue;
      if (
        entry === "locks" &&
        (yield* fs.readDirectory(path.join(separateStore, entry))).length === 0
      ) {
        continue;
      }
      return true;
    }
    if (entries.includes("fox.db") && hasStoreData(path.join(separateStore, "fox.db"))) {
      return true;
    }
    if (entries.includes("fox.db-wal") && !entries.includes("fox.db")) return true;
    if (entries.length === 0) return false;
    const daemon = yield* run(path.join(bundle, "fox"), ["daemon", "status"], separateStore);
    return daemon?.trim() !== "foxd not running";
  }).pipe(Effect.catchCause(() => Effect.succeed(true)));

  const versionOf = (fox: string) =>
    run(fox, ["--version"]).pipe(Effect.map((output) => Foxdb.readVersion(fox, output).version));

  if (inAppSandbox(env)) {
    const activateBundle = Effect.gen(function* () {
      yield* fs.makeDirectory(separateStore, { recursive: true });
      env.FOXDB_HOME = separateStore;
      pinPath(env, bundle);
      const version = Foxdb.readVersion(
        path.join(bundle, "fox"),
        yield* run(path.join(bundle, "fox"), ["--version"], separateStore),
      ).version;
      return {
        source: "bundled",
        store: "separate",
        version,
        outdated: null,
        repairable: true,
      } satisfies FoxdbSelection;
    });
    const selection = yield* Ref.make<FoxdbSelection>(
      yield* activateBundle.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not set up foxdb in this Fox.", cause).pipe(
            Effect.as({
              source: "none",
              store: "separate",
              version: null,
              outdated: null,
              repairable: true,
            } as const),
          ),
        ),
      ),
    );
    const permit = yield* Semaphore.make(1);
    const repairBundle: FoxdbInstallShape["update"] = Effect.gen(function* () {
      const latest = yield* activateBundle;
      yield* Ref.set(selection, latest);
      const failed = (detail: string) =>
        new FoxdbUpdateFailure({ directory: separateStore, detail });
      if (latest.version === null) return yield* failed("Could not start the bundled fox program.");
      const daemon = yield* run(path.join(bundle, "foxd"), ["--version"], separateStore);
      if (!daemon?.trim()) return yield* failed("Could not start the bundled foxd program.");
      const daemonStatus = yield* run(
        path.join(bundle, "fox"),
        ["daemon", "status"],
        separateStore,
      );
      if (!/^foxd (?:running at \S|not running(?:\s|$))/.test(daemonStatus ?? "")) {
        return yield* failed("The bundled FoxDB did not answer the daemon check.");
      }
      const reply = yield* run(
        path.join(bundle, "fox"),
        ["mcp"],
        separateStore,
        Foxdb.FOXDB_MCP_TOOL_REQUEST,
      );
      if (!Foxdb.foxdbMcpAnswers(reply)) {
        return yield* failed("The bundled FoxDB did not answer the tool check.");
      }
      return {};
    }).pipe(
      Effect.catchTags({
        PlatformError: (cause) =>
          Effect.fail(
            new FoxdbUpdateFailure({
              directory: separateStore,
              detail: "Fox could not open its FoxDB store.",
              cause,
            }),
          ),
      }),
    );
    return {
      current: Ref.get(selection),
      update: permit.withPermits(1)(repairBundle),
    } satisfies FoxdbInstallShape;
  }
  /** Installed copies, newest first. One that cannot say its version counts as the oldest. */
  const installed = Effect.gen(function* () {
    // The usual folder comes first: a link to it elsewhere on PATH is the same copy.
    const found = [yield* find(path.join(homeBin, "fox")), yield* find("fox")];
    const copies = new Map<
      string,
      { readonly fox: string; readonly file: string; readonly version: string | null }
    >();
    for (const command of found) {
      if (command === undefined) continue;
      const fox = path.resolve(cwd, command);
      const file = yield* fs.realPath(fox);
      if (!copies.has(file)) copies.set(file, { fox, file, version: yield* versionOf(file) });
    }
    return [...copies.values()].toSorted((left, right) =>
      compareSemverVersions(right.version ?? "0.0.0", left.version ?? "0.0.0"),
    );
  });

  const replaceFile = Effect.fnUntraced(function* (
    target: string,
    write: (temporary: string) => Effect.Effect<void, PlatformError.PlatformError>,
  ) {
    const temporary = `${target}.new`;
    yield* fs.remove(temporary, { force: true });
    yield* write(temporary);
    yield* fs.rename(temporary, target);
  });
  const copyExecutables = Effect.fnUntraced(function* (from: string, to: string) {
    yield* fs.makeDirectory(to, { recursive: true });
    // Copy both before replacing either, so a full disk does not leave two builds mixed.
    for (const name of EXECUTABLES) {
      const temporary = path.join(to, `${name}.new`);
      yield* fs.remove(temporary, { force: true });
      yield* fs.copyFile(path.join(from, name), temporary);
      yield* fs.chmod(temporary, 0o755);
    }
    // A rename keeps a daemon that runs the old file going.
    for (const name of EXECUTABLES) {
      yield* fs.rename(path.join(to, `${name}.new`), path.join(to, name));
    }
  });
  const hashOf = (file: string) =>
    fs.stream(file, { chunkSize: 1_048_576 }).pipe(
      Stream.runFold(
        () => NodeCrypto.createHash("sha256"),
        (hash, chunk) => hash.update(chunk),
      ),
      Effect.map((hash) => hash.digest("hex")),
    );
  const modified = (file: string) =>
    fs.stat(file).pipe(Effect.map((info) => Option.getOrUndefined(info.mtime)?.getTime() ?? 0));
  const packaged = Effect.forEach(EXECUTABLES, (name) => modified(path.join(bundle, name))).pipe(
    Effect.map((times) => Math.max(...times)),
  );
  const readRecord = (file: string) =>
    fs.readFileString(file).pipe(
      Effect.flatMap(decodeRecord),
      Effect.orElseSucceed(() => undefined),
    );
  const recordText = Effect.gen(function* () {
    return yield* encodeRecord({
      packaged: yield* packaged,
      fox: yield* hashOf(path.join(bundle, "fox")),
      foxd: yield* hashOf(path.join(bundle, "foxd")),
      skill: yield* hashOf(path.join(bundle, "skill/SKILL.md")),
    }).pipe(Effect.orDie);
  });
  const isBundled = Effect.fnUntraced(function* (directory: string) {
    for (const name of EXECUTABLES) {
      const [ours, theirs] = [path.join(bundle, name), path.join(directory, name)];
      if (!(yield* fs.exists(theirs))) return false;
      if ((yield* fs.stat(ours)).size !== (yield* fs.stat(theirs)).size) return false;
      if ((yield* hashOf(ours)) !== (yield* hashOf(theirs))) return false;
    }
    return true;
  });

  /** Whether every fox, foxd and skill in the folder is the one in the record, and nothing else is there. */
  const holdsOnly = Effect.fnUntraced(function* (
    directory: string,
    record: typeof InstallRecord.Type,
  ) {
    const hashes = new Map([
      ["fox", record.fox],
      ["foxd", record.foxd],
      ["SKILL.md", record.skill],
    ]);
    for (const entry of yield* fs.readDirectory(directory, { recursive: true })) {
      const file = path.join(directory, entry);
      if (entry === BACKUP_MARKER || (yield* fs.stat(file)).type === "Directory") continue;
      const hash = hashes.get(path.basename(entry));
      if (hash === undefined || (yield* hashOf(file)) !== hash) return false;
    }
    return true;
  });

  const newBackup = Effect.gen(function* () {
    const stamp = DateTime.formatIso(yield* DateTime.now).replaceAll(/[:.]/g, "-");
    const backup = path.join(home, "backup", stamp);
    let free = backup;
    for (let count = 2; yield* fs.exists(free); count++) free = `${backup}-${count}`;
    return free;
  });
  /** Fills an empty folder with the files of these folders, and the skill. */
  const backUp = Effect.fnUntraced(function* (backup: string, directories: Iterable<string>) {
    for (const directory of directories) {
      // The usual folder's files lie at the top; those of any other keep their folder's path.
      const target = directory === homeBin ? backup : path.join(backup, "other", directory);
      yield* fs.makeDirectory(target, { recursive: true });
      for (const name of EXECUTABLES) {
        const file = path.join(directory, name);
        if (yield* fs.exists(file)) yield* fs.copyFile(file, path.join(target, name));
      }
    }
    if (yield* fs.exists(skillFile)) yield* fs.copyFile(skillFile, path.join(backup, "SKILL.md"));
    const record = yield* readRecord(recordFile);
    if (record !== undefined && (yield* holdsOnly(backup, record))) {
      yield* fs.copyFile(recordFile, path.join(backup, BACKUP_MARKER));
    }
  });

  /**
   * Puts the bundled files into these folders and returns the backup of the old ones. Writes and
   * checks every new file before the backup, and replaces nothing before both are complete.
   */
  const putBundle = Effect.fnUntraced(function* (
    directories: Iterable<string>,
    options: { readonly skill: boolean },
  ) {
    const text = yield* recordText;
    const files = [...directories].flatMap((directory) =>
      EXECUTABLES.map((name) => ({
        from: path.join(bundle, name),
        to: path.join(directory, name),
        mode: 0o755,
      })),
    );
    if (options.skill) {
      files.push({ from: path.join(bundle, "skill/SKILL.md"), to: skillFile, mode: 0o644 });
    }
    const hashIfAny = (file: string) => hashOf(file).pipe(Effect.orElseSucceed(() => undefined));
    const before = yield* Effect.forEach(files, ({ to }) => hashIfAny(to));
    const backup = yield* newBackup;
    const staged: Array<string> = [];
    let backupMade = false;

    const cleanUp = Effect.gen(function* () {
      for (const file of staged) yield* fs.remove(file, { force: true }).pipe(Effect.ignore);
      if (!backupMade) return;
      const now = yield* Effect.forEach(files, ({ to }) => hashIfAny(to));
      if (now.every((hash, index) => hash === before[index])) {
        yield* fs.remove(backup, { recursive: true });
      }
    }).pipe(
      Effect.catch((cause) => Effect.logWarning("Could not clean up a failed update.", cause)),
    );

    yield* Effect.gen(function* () {
      for (const { from, to, mode } of files) {
        const temporary = `${to}.new`;
        yield* fs.makeDirectory(path.dirname(to), { recursive: true });
        yield* fs.remove(temporary, { force: true });
        staged.push(temporary);
        yield* fs.copyFile(from, temporary);
        yield* fs.chmod(temporary, mode);
        if ((yield* hashOf(temporary)) !== (yield* hashOf(from))) {
          return yield* new FoxdbUpdateFailure({ directory: path.dirname(to) });
        }
      }
      const temporaryRecord = `${recordFile}.new`;
      yield* fs.remove(temporaryRecord, { force: true });
      staged.push(temporaryRecord);
      yield* fs.writeFileString(temporaryRecord, text);
      if (before.some((hash) => hash !== undefined)) {
        yield* fs.makeDirectory(path.dirname(backup), { recursive: true });
        yield* fs.makeDirectory(backup);
        backupMade = true;
        yield* backUp(backup, directories);
      }
      // A rename keeps a daemon that runs the old file going, and replaces a link itself, not the
      // file it points to.
      for (const { to } of files) yield* fs.rename(`${to}.new`, to);
      yield* fs.rename(temporaryRecord, recordFile);
    }).pipe(Effect.onError(() => cleanUp));
    return backup;
  });

  const isOwnBackup = Effect.fnUntraced(function* (backup: string) {
    const record = yield* readRecord(path.join(backup, BACKUP_MARKER));
    return record !== undefined && (yield* holdsOnly(backup, record));
  });
  /** Deletes backups of Fox's own files except the two newest, and never this new one. */
  const pruneBackups = Effect.fnUntraced(
    function* (latest: string) {
      const directory = path.dirname(latest);
      const earlier: Array<string> = [];
      for (const name of yield* fs.readDirectory(directory)) {
        const backup = path.join(directory, name);
        if (backup !== latest && (yield* isOwnBackup(backup))) earlier.push(backup);
      }
      const kept = (yield* isOwnBackup(latest)) ? 1 : 2;
      // The names are times, so the last is the newest.
      for (const backup of earlier.toSorted().slice(0, -kept)) {
        yield* fs.remove(backup, { recursive: true });
      }
    },
    Effect.catch((cause) => Effect.logWarning("Could not delete old foxdb backups.", cause)),
  );

  /**
   * A running foxd answers with the old code until it ends, and foxdb never restarts it. Starts
   * the new one only where one ran.
   */
  const restartDaemon = Effect.fnUntraced(
    function* (directory: string) {
      const fox = path.join(active, "fox");
      const socketOf = run(fox, ["daemon", "status"], directory).pipe(
        Effect.map((output) => /^foxd running at (.+)$/m.exec(output ?? "")?.[1]),
      );
      const socket = yield* socketOf;
      if (socket === undefined) return;
      yield* run(fox, ["daemon", "stop"], directory);
      // It removes its socket last. One started before that would lose its own socket.
      const poll = Duration.millis(200);
      for (let tries = 0; yield* fs.exists(socket); tries++) {
        // Already the next one: a stopping daemon does not answer.
        if ((yield* socketOf) !== undefined) return;
        if (tries === 50)
          return yield* Effect.logWarning("The old foxd did not stop.", { directory });
        yield* Effect.sleep(poll);
      }
      const comesUp = Effect.gen(function* () {
        for (let tries = 0; tries < 10; tries++) {
          if ((yield* socketOf) !== undefined) return true;
          yield* Effect.sleep(poll);
        }
        return false;
      });
      // A service manager starts it again by itself.
      if (yield* comesUp) return;
      // Unreferenced, so it outlives Fox as the old one would have.
      yield* spawner
        .spawn(
          ChildProcess.make(path.join(active, "foxd"), [], {
            cwd: directory,
            env: { ...stripAppImageRuntimeEnv(env), FOXDB_HOME: directory },
            detached: true,
            stdin: "ignore",
            stdout: "ignore",
            stderr: "ignore",
          }),
        )
        .pipe(
          Effect.flatMap((child) => child.unref),
          Effect.asVoid,
          Effect.scoped,
        );
      if (!(yield* comesUp)) yield* Effect.logWarning("The new foxd did not start.", { directory });
    },
    Effect.catch((cause) => Effect.logWarning("Could not restart foxd.", cause)),
  );

  /** Refreshes the copy in the state directory when the app brought another build. */
  const copyBundle = Effect.gen(function* () {
    const stamp = (yield* Effect.forEach(EXECUTABLES, (name) => fs.stat(path.join(bundle, name))))
      .map((info) => `${info.size}:${Option.getOrUndefined(info.mtime)?.getTime()}`)
      .join(" ");
    const stampFile = path.join(copy, "bundle");
    const copied = yield* fs.readFileString(stampFile).pipe(Effect.orElseSucceed(() => ""));
    if (copied === stamp) return;
    yield* copyExecutables(bundle, copy);
    yield* fs.writeFileString(stampFile, stamp);
  });

  const activate = Effect.fnUntraced(function* (
    files: Readonly<Record<(typeof EXECUTABLES)[number], string | undefined>>,
    store: FoxdbSelection["store"],
  ) {
    yield* fs.makeDirectory(active, { recursive: true });
    const directory = storeHome(store);
    if (store === "separate") yield* fs.makeDirectory(directory, { recursive: true });
    for (const name of EXECUTABLES) {
      const file = files[name];
      const target = path.join(active, name);
      if (file === undefined) {
        yield* fs.remove(target, { force: true });
        continue;
      }
      // Agents can start MCP servers with a reduced environment.
      yield* replaceFile(target, (temporary) =>
        fs
          .writeFileString(
            temporary,
            `#!/bin/sh\nexport FOXDB_HOME=${shellWord(directory)}\nexec ${shellWord(file)} "$@"\n`,
          )
          .pipe(Effect.andThen(fs.chmod(temporary, 0o755))),
      );
    }
    env.FOXDB_HOME = directory;
  });

  /** Whether the bundled foxdb would create or change the shared store. */
  const wouldMigrate = run(path.join(bundle, "fox"), [
    "status",
    "--workspace",
    stateDir,
    "--read-only",
    "--json",
  ]).pipe(
    Effect.map(Foxdb.decodeWorkspaceStatus),
    Effect.map(
      Option.match({
        onNone: () => true,
        onSome: ({ store }) => store.migration_needed || typeof store.schema !== "number",
      }),
    ),
  );

  /**
   * For an installed foxdb with the bundled version number: replaces it when the bundle is a later
   * build and Fox itself put the installed files there. Returns whether another build stays that
   * the person may replace.
   */
  const refresh = Effect.fnUntraced(function* (
    newest: { readonly fox: string; readonly file: string },
    others: boolean,
  ) {
    const record = yield* readRecord(recordFile);
    const built = yield* packaged;
    if (record !== undefined && built <= record.packaged) return { otherBuild: false };
    const directory = path.dirname(newest.file);
    if (yield* isBundled(directory)) return { otherBuild: false };
    const target = path.join(homeBin, "fox");
    const untouched =
      record !== undefined &&
      newest.fox === target &&
      (yield* hashOf(target)) === record.fox &&
      (yield* hashOf(path.join(homeBin, "foxd")).pipe(Effect.orElseSucceed(() => ""))) ===
        record.foxd;
    // Files put there after this bundle was packaged may be the later build.
    if (!untouched) return { otherBuild: built > (yield* modified(newest.file)) };
    // The bundle would upgrade the store for good, under a copy that Fox does not replace here.
    if (others && (yield* wouldMigrate)) return { otherBuild: true };
    const skillUntouched =
      (yield* hashOf(skillFile).pipe(Effect.orElseSucceed(() => ""))) === record.skill;
    const backup = yield* putBundle([homeBin], { skill: skillUntouched });
    yield* Effect.logInfo("Replaced foxdb with the later build in this Fox.", { home, backup });
    yield* pruneBackups(backup);
    return { otherBuild: false, refreshed: true };
  });

  const select = Effect.fnUntraced(function* (
    keepStore?: FoxdbSelection["store"],
    sharedAvailable = true,
  ) {
    const reserveSeparate =
      keepStore === "separate" || (keepStore === undefined && (yield* keepSeparateStore));
    const bundledVersion = yield* versionOf(path.join(bundle, "fox"));
    const [newest, ...others] = sharedAvailable ? yield* installed : [];
    if (
      newest?.version != null &&
      (bundledVersion === null || compareSemverVersions(newest.version, bundledVersion) >= 0)
    ) {
      const { otherBuild, refreshed } =
        bundledVersion !== null && compareSemverVersions(newest.version, bundledVersion) === 0
          ? yield* refresh(newest, others.length > 0).pipe(
              Effect.catch((cause) =>
                Effect.logWarning("Could not replace foxdb with the later build.", cause).pipe(
                  Effect.as({ otherBuild: true, refreshed: false }),
                ),
              ),
            )
          : { otherBuild: false, refreshed: false };
      const beside = yield* find(path.join(path.dirname(newest.file), "foxd"));
      const foxd = beside ?? (yield* find("foxd")) ?? (yield* find(path.join(homeBin, "foxd")));
      const store = reserveSeparate ? "separate" : "shared";
      yield* activate({ fox: newest.file, foxd }, store);
      if (refreshed && foxd !== undefined)
        yield* Effect.forkDetach(restartDaemon(storeHome(store)));
      return {
        source: "installed",
        store,
        version: newest.version,
        outdated: null,
        ...(otherBuild ? { otherBuild } : {}),
      } satisfies FoxdbSelection;
    }
    const store =
      keepStore ??
      (reserveSeparate || !sharedAvailable || (yield* wouldMigrate) ? "separate" : "shared");
    // Only an AppImage's own process has this.
    const directory = env.APPIMAGE === undefined ? bundle : copy;
    if (directory === copy) yield* copyBundle;
    else yield* fs.remove(copy, { recursive: true, force: true });
    yield* activate(
      { fox: path.join(directory, "fox"), foxd: path.join(directory, "foxd") },
      store,
    );
    return {
      source: "bundled",
      store,
      version: bundledVersion,
      outdated: newest === undefined ? null : (newest.version ?? "unknown"),
    } satisfies FoxdbSelection;
  });

  const missingFolder = findDisconnectedFolder(home).pipe(
    Effect.provideService(FileSystem.FileSystem, fs),
    Effect.provideService(Path.Path, path),
  );
  const off = (missing: DisconnectedFolder): FoxdbSelection => ({
    source: "none",
    store: "shared",
    version: null,
    outdated: null,
    missingFolder: missing,
  });

  yield* fs.makeDirectory(stateDir, { recursive: true });
  const missingAtStart = yield* missingFolder;
  const selection = yield* Ref.make<FoxdbSelection>(
    missingAtStart === undefined
      ? yield* select()
      : (yield* keepSeparateStore)
        ? yield* select("separate", false)
        : off(missingAtStart),
  );
  pinPath(env, active);

  const update = Effect.gen(function* () {
    const { version, store, source } = yield* Ref.get(selection);
    const directories = new Set([homeBin]);
    for (const copy of yield* installed) {
      const order =
        copy.version === null ? -1 : compareSemverVersions(copy.version, version ?? "0.0.0");
      if (order < 0 || (order === 0 && !(yield* isBundled(path.dirname(copy.file))))) {
        directories.add(path.dirname(copy.fox));
      }
    }
    // Check every folder first, so a refusal leaves all of them as they were.
    for (const directory of directories) {
      yield* fs.makeDirectory(directory, { recursive: true }).pipe(
        Effect.andThen(fs.access(directory, { writable: true })),
        Effect.mapError((cause) => new FoxdbUpdateFailure({ directory, cause })),
      );
    }
    const backup = yield* putBundle(directories, { skill: true });
    yield* pruneBackups(backup);
    // Running agents and terminals already inherited the selected home.
    const latest = yield* select(source === "none" ? undefined : store);
    yield* Ref.set(selection, latest);
    yield* restartDaemon(storeHome(latest.store));
    return { backup };
  }).pipe(
    Effect.catchTags({
      PlatformError: (cause) => Effect.fail(new FoxdbUpdateFailure({ directory: home, cause })),
    }),
  );

  const permit = yield* Semaphore.make(1);
  const selectAgain = permit.withPermits(1)(
    Effect.gen(function* () {
      if ((yield* Ref.get(selection)).missingFolder === undefined) return;
      yield* Ref.set(selection, yield* select());
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not set up the bundled foxdb.", cause).pipe(
          Effect.andThen(unavailable.current),
          Effect.flatMap((none) => Ref.set(selection, none)),
        ),
      ),
    ),
  );
  /** Off while the drive that foxdb's folder is on is away, chosen again once it is back. */
  const current = Effect.gen(function* () {
    const latest = yield* Ref.get(selection);
    // A separate store does not need that folder.
    if (latest.store === "separate") return latest;
    const missing = yield* missingFolder;
    if (missing !== undefined) yield* Ref.set(selection, off(missing));
    else if (latest.missingFolder !== undefined) yield* selectAgain;
    return yield* Ref.get(selection);
  });
  if ((yield* Ref.get(selection)).missingFolder !== undefined) {
    yield* Effect.logWarning("foxdb is off: its folder is not connected.", missingAtStart);
    // Agents use foxdb without anyone opening its settings page.
    yield* current.pipe(
      Effect.delay("5 seconds"),
      Effect.repeat({ while: (latest) => latest.missingFolder !== undefined }),
      Effect.forkDetach,
    );
  }
  return {
    current,
    update: permit.withPermits(1)(update),
  } satisfies FoxdbInstallShape;
});
