import type { FoxdbSelection } from "@t3tools/contracts/rpc";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { compareSemverVersions } from "@t3tools/shared/semver";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ProcessRunner from "../processRunner.ts";
import * as Foxdb from "./Foxdb.ts";
import { pinPath } from "../process/PinnedPath.ts";

const EXECUTABLES = ["fox", "foxd"] as const;

export class FoxdbUpdateFailure extends Schema.TaggedError<FoxdbUpdateFailure>()(
  "FoxdbUpdateFailure",
  { directory: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return `Could not replace foxdb in ${this.directory}. Check that your user may write there, then try again.`;
  }
}

export interface FoxdbInstallShape {
  readonly current: Effect.Effect<FoxdbSelection>;
  /** Replaces every older copy with the bundled one and keeps the old files in `backup`. */
  readonly update: Effect.Effect<{ readonly backup: string }, FoxdbUpdateFailure>;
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
  if (resources === undefined) return undefined;
  const directory = path.join(resources, "foxdb");
  return (yield* fs.exists(path.join(directory, "fox"))) ? directory : undefined;
}).pipe(Effect.orElseSucceed(() => undefined));

const shellWord = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/**
 * Puts the newer of the bundled and the installed foxdb first on PATH, for this server, its agents
 * and its terminals. That folder's path never changes, so a saved MCP entry follows a later choice.
 * The bundled copy runs from the state directory, because an AppImage's files vanish when it quits.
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
  const resolve = yield* SpawnExecutableResolution;
  const platform = yield* HostProcess.Platform;
  const env = yield* HostProcess.Environment;
  const cwd = yield* HostProcess.WorkingDirectory;
  const home = path.resolve(
    cwd,
    env.FOXDB_HOME ?? path.join(yield* HostProcess.HomeDirectory, ".foxdb"),
  );
  const own = path.join(stateDir, "foxdb");
  const [active, copy, separateStore] = ["bin", "app", "store"].map((name) =>
    path.join(own, name),
  ) as [string, string, string];
  const searchPath = (env.PATH ?? "")
    .split(":")
    .filter((directory) => directory !== active)
    .join(":");

  const find = (name: string) =>
    Effect.promise(async () => resolve(name, platform, { ...env, PATH: searchPath })).pipe(
      Effect.catchCause(() => Effect.undefined),
    );
  const run = (command: string, args: ReadonlyArray<string>) =>
    runner
      .run({
        command,
        args,
        cwd: stateDir,
        env: { ...env, FOXDB_HOME: home },
        timeout: "5 seconds",
        maxOutputBytes: 65_536,
        outputMode: "truncate",
      })
      .pipe(
        Effect.map((result) => (result.code === 0 ? result.stdout : undefined)),
        Effect.orElseSucceed(() => undefined),
      );
  const versionOf = (fox: string) =>
    run(fox, ["--version"]).pipe(Effect.map((output) => Foxdb.readVersion(fox, output).version));

  /** Installed copies, newest first. One that cannot say its version counts as the oldest. */
  const installed = Effect.gen(function* () {
    // The usual folder comes first: a link to it elsewhere on PATH is the same copy.
    const found = [yield* find(path.join(home, "bin/fox")), yield* find("fox")];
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
    // A rename keeps a daemon that runs the old file going.
    yield* fs.rename(temporary, target);
  });
  const copyExecutables = Effect.fnUntraced(function* (from: string, to: string) {
    yield* fs.makeDirectory(to, { recursive: true });
    for (const name of EXECUTABLES) {
      yield* replaceFile(path.join(to, name), (temporary) =>
        fs
          .copyFile(path.join(from, name), temporary)
          .pipe(Effect.andThen(fs.chmod(temporary, 0o755))),
      );
    }
  });
  const copySkill = Effect.gen(function* () {
    yield* fs.makeDirectory(path.join(home, "skill"), { recursive: true });
    yield* replaceFile(path.join(home, "skill/SKILL.md"), (temporary) =>
      fs.copyFile(path.join(bundle, "skill/SKILL.md"), temporary),
    );
  });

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
    for (const name of EXECUTABLES) {
      const file = files[name];
      const target = path.join(active, name);
      if (file === undefined) {
        yield* fs.remove(target, { force: true });
        continue;
      }
      yield* replaceFile(target, (temporary) =>
        store === "shared"
          ? fs.symlink(file, temporary)
          : // Agents start MCP servers with a reduced environment, so the script names the store.
            fs
              .writeFileString(
                temporary,
                `#!/bin/sh\nexport FOXDB_HOME=${shellWord(separateStore)}\nexec ${shellWord(file)} "$@"\n`,
              )
              .pipe(Effect.andThen(fs.chmod(temporary, 0o755))),
      );
    }
  });

  /** Whether the bundled foxdb would change the shared store, which older tools still use. */
  const wouldMigrate = run(path.join(bundle, "fox"), [
    "status",
    "--workspace",
    home,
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

  const select = Effect.gen(function* () {
    const bundledVersion = yield* versionOf(path.join(bundle, "fox"));
    let [newest] = yield* installed;
    if (newest === undefined && (yield* find(path.join(home, "bin/foxd"))) === undefined) {
      yield* copyExecutables(bundle, path.join(home, "bin"));
      yield* copySkill;
      yield* Effect.logInfo("Installed the bundled foxdb.", { home });
      [newest] = yield* installed;
    }
    if (
      newest?.version != null &&
      (bundledVersion === null || compareSemverVersions(newest.version, bundledVersion) >= 0)
    ) {
      const beside = yield* find(path.join(path.dirname(newest.file), "foxd"));
      const foxd = beside ?? (yield* find("foxd")) ?? (yield* find(path.join(home, "bin/foxd")));
      yield* activate({ fox: newest.file, foxd }, "shared");
      return {
        source: "installed",
        store: "shared",
        version: newest.version,
        outdated: null,
      } satisfies FoxdbSelection;
    }
    const store = (yield* wouldMigrate) ? "separate" : "shared";
    yield* copyBundle;
    if (store === "separate") yield* fs.makeDirectory(separateStore, { recursive: true });
    yield* activate({ fox: path.join(copy, "fox"), foxd: path.join(copy, "foxd") }, store);
    return {
      source: "bundled",
      store,
      version: bundledVersion,
      outdated: newest?.version ?? "unknown",
    } satisfies FoxdbSelection;
  });

  yield* fs.makeDirectory(stateDir, { recursive: true });
  const selection = yield* Ref.make<FoxdbSelection>(yield* select);
  pinPath(env, active);

  const update = Effect.gen(function* () {
    const { version } = yield* Ref.get(selection);
    const outdated = (yield* installed).filter(
      (copy) =>
        copy.version === null ||
        (version !== null && compareSemverVersions(copy.version, version) < 0),
    );
    const directories = new Set([
      ...outdated.map(({ fox }) => path.dirname(fox)),
      path.join(home, "bin"),
    ]);
    // Check every folder first, so a refusal leaves all of them as they were.
    for (const directory of directories) {
      yield* fs.makeDirectory(directory, { recursive: true }).pipe(
        Effect.andThen(fs.access(directory, { writable: true })),
        Effect.mapError((cause) => new FoxdbUpdateFailure({ directory, cause })),
      );
    }
    const stamp = DateTime.formatIso(yield* DateTime.now).replaceAll(/[:.]/g, "-");
    const backup = path.join(home, "backup", stamp);
    yield* fs.makeDirectory(backup, { recursive: true });
    for (const directory of directories) {
      // The usual folder's files lie at the top; those of any other keep their folder's path.
      const target =
        directory === path.join(home, "bin") ? backup : path.join(backup, "other", directory);
      yield* fs.makeDirectory(target, { recursive: true });
      for (const name of EXECUTABLES) {
        const file = path.join(directory, name);
        if (yield* fs.exists(file)) yield* fs.copyFile(file, path.join(target, name));
      }
    }
    const skill = path.join(home, "skill/SKILL.md");
    if (yield* fs.exists(skill)) yield* fs.copyFile(skill, path.join(backup, "SKILL.md"));
    // Replaces a link itself, not the file it points to.
    for (const directory of directories) yield* copyExecutables(bundle, directory);
    yield* copySkill;
    yield* Ref.set(selection, yield* select);
    return { backup };
  }).pipe(
    Effect.catchTags({
      PlatformError: (cause) => Effect.fail(new FoxdbUpdateFailure({ directory: home, cause })),
    }),
  );

  const permit = yield* Semaphore.make(1);
  return {
    current: Ref.get(selection),
    update: permit.withPermits(1)(update),
  } satisfies FoxdbInstallShape;
});
