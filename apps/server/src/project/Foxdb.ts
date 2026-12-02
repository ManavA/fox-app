// @effect-diagnostics nodeBuiltinImport:off -- Snapshot validation needs nanosecond file timestamps.
import * as NodeFSP from "node:fs/promises";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";
import type { FoxdbDiagnostics, FoxdbVersion, ProjectId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { mergePathValues, SpawnExecutableResolution } from "@t3tools/shared/shell";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProcessRunner from "../processRunner.ts";

export class FoxdbIndexError extends Schema.TaggedError<FoxdbIndexError>()("FoxdbIndexError", {
  reason: Schema.Literals(["missing-executables", "project-not-found", "project-lookup", "index"]),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    switch (this.reason) {
      case "missing-executables":
        return "Install fox and foxd on this computer first.";
      case "project-not-found":
        return "The project is no longer available.";
      case "project-lookup":
        return "Could not look up the project.";
      case "index":
        return "FoxDB could not index the project.";
    }
  }
}

class FoxdbExecutableLookupError extends Schema.TaggedError<FoxdbExecutableLookupError>()(
  "FoxdbExecutableLookupError",
  { cause: Schema.Defect() },
) {}

export class Foxdb extends Context.Service<
  Foxdb,
  {
    readonly status: Effect.Effect<{
      readonly fox: boolean;
      readonly foxd: boolean;
      readonly version: FoxdbVersion;
    }>;
    readonly probe: (
      projectRoot: string,
      worktree: string | null,
    ) => Effect.Effect<
      Pick<FoxdbDiagnostics, "version" | "daemon" | "projectIndex" | "worktreeIndex">
    >;
    readonly indexProject: (projectId: ProjectId) => Effect.Effect<void, FoxdbIndexError>;
  }
>()("t3/project/Foxdb") {}

export const makeExecutableFinder = Effect.gen(function* () {
  const resolve = yield* SpawnExecutableResolution;
  const env = yield* HostProcess.Environment;
  const cwd = yield* HostProcess.WorkingDirectory;
  const platform = yield* HostProcess.Platform;
  const home = yield* HostProcess.HomeDirectory;
  const path = yield* Path.Path;
  return Effect.fn("Foxdb.findExecutable")((name: "fox" | "foxd") =>
    Effect.tryPromise({
      try: async () => {
        const installed = path.resolve(
          cwd,
          env.FOXDB_HOME ?? path.join(home, ".foxdb"),
          "bin",
          name,
        );
        const executable =
          (await resolve(name, platform, env)) ?? (await resolve(installed, platform, env));
        return executable === undefined ? undefined : path.resolve(cwd, executable);
      },
      catch: (cause) => new FoxdbExecutableLookupError({ cause }),
    }).pipe(Effect.orElseSucceed(() => undefined)),
  );
});

export const findExecutable = (name: "fox" | "foxd") =>
  Effect.flatMap(makeExecutableFinder, (find) => find(name));

export const readVersion = (
  executable: string | undefined,
  output: string | undefined,
): FoxdbVersion => {
  if (executable === undefined) return { state: "missing", path: null, version: null };
  const match =
    /^fox ((0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([\da-z-]+(?:\.[\da-z-]+)*))?(?:\+[\da-z-]+(?:\.[\da-z-]+)*)?)$/i.exec(
      output?.trim() ?? "",
    );
  const [, version, major, minor, patch, prerelease] = match ?? [];
  if (version === undefined || prerelease?.split(".").some((part) => /^0\d+$/.test(part))) {
    return { state: "unreadable", path: executable, version: null };
  }
  const supported =
    Number(major) > 0 ||
    Number(minor) > 3 ||
    (Number(minor) === 3 && (prerelease === undefined || Number(patch) > 0));
  return { state: supported ? "ok" : "too-old", path: executable, version };
};

const missingFile = (error: unknown) =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

const readIndexSnapshot = async (
  filename: string,
  projectRoots: ReadonlyArray<string>,
  worktreeRoots: ReadonlyArray<string> | null,
): Promise<Pick<FoxdbDiagnostics, "projectIndex" | "worktreeIndex">> => {
  const both = (state: FoxdbDiagnostics["projectIndex"]) => ({
    projectIndex: state,
    worktreeIndex: worktreeRoots === null ? null : state,
  });
  const store = await NodeFSP.realpath(filename).catch((error: unknown) => {
    if (missingFile(error)) return undefined;
    throw error;
  });
  if (store === undefined) return both("unindexed");

  const walEmpty = () =>
    NodeFSP.stat(`${store}-wal`, { bigint: true }).then(
      ({ size }) => size === 0n,
      (error: unknown) => {
        if (missingFile(error)) return true;
        throw error;
      },
    );

  const before = await NodeFSP.stat(store, { bigint: true });
  if (!(await walEmpty())) return both("unavailable");

  const uri = NodeURL.pathToFileURL(store);
  // SQLite's ordinary read-only mode can create WAL sidecars. Immutable mode ignores the WAL.
  uri.search = "?mode=ro&immutable=1";
  const result = (() => {
    using db = new NodeSqlite.DatabaseSync(uri, { readOnly: true });
    const coveringRoot = db.prepare(
      "SELECT 1 FROM project WHERE indexed_at IS NOT NULL AND root IN (SELECT value FROM json_each(?)) LIMIT 1",
    );
    const indexState = (roots: ReadonlyArray<string>) =>
      coveringRoot.get(JSON.stringify(roots)) === undefined
        ? ("unindexed" as const)
        : ("indexed" as const);
    return {
      projectIndex: indexState(projectRoots),
      worktreeIndex: worktreeRoots === null ? null : indexState(worktreeRoots),
    };
  })();

  if (!(await walEmpty())) return both("unavailable");
  const after = await NodeFSP.stat(store, { bigint: true });
  return before.ino === after.ino &&
    before.dev === after.dev &&
    before.size === after.size &&
    before.mtimeNs === after.mtimeNs &&
    before.ctimeNs === after.ctimeNs
    ? result
    : both("unavailable");
};

const make = Effect.gen(function* () {
  const projects = yield* ProjectStore.ProjectStoreV2;
  const fs = yield* FileSystem.FileSystem;
  const runner = yield* ProcessRunner.ProcessRunner;
  const path = yield* Path.Path;
  const cwd = yield* HostProcess.WorkingDirectory;
  const env = yield* HostProcess.Environment;
  const platform = yield* HostProcess.Platform;
  const home = yield* HostProcess.HomeDirectory;
  const find = yield* makeExecutableFinder;
  const executables = Effect.all({ fox: find("fox"), foxd: find("foxd") });
  const probeEnv = {
    ...env,
    FOXDB_HOME: path.resolve(cwd, env.FOXDB_HOME ?? path.join(home, ".foxdb")),
  };
  const read = (executable: string | undefined, args: ReadonlyArray<string>) =>
    executable === undefined
      ? Effect.undefined
      : runner
          .run({
            command: executable,
            args,
            cwd,
            env: probeEnv,
            timeout: "3 seconds",
            maxOutputBytes: 65_536,
            outputMode: "truncate",
          })
          .pipe(
            Effect.map((result) =>
              result.code === 0 &&
              !result.timedOut &&
              !result.stdoutTruncated &&
              !result.stdoutInvalidUtf8
                ? result.stdout
                : undefined,
            ),
            Effect.orElseSucceed(() => undefined),
          );
  const version = (fox: string | undefined) =>
    read(fox, ["--version"]).pipe(Effect.map((output) => readVersion(fox, output)));
  const canonicalRoot = (root: string) =>
    fs.realPath(root).pipe(Effect.orElseSucceed(() => path.resolve(root)));
  const coveringRoots = Effect.fn("Foxdb.coveringRoots")(function* (root: string) {
    let current = yield* canonicalRoot(root);
    const roots = [current];
    while (path.dirname(current) !== current) {
      current = path.dirname(current);
      roots.push(current);
    }
    return roots;
  });
  const probe = Effect.fn("Foxdb.probe")(function* (projectRoot: string, worktree: string | null) {
    const { fox, foxd } = yield* executables;
    const result = yield* Effect.all(
      {
        version: version(fox),
        daemon: read(fox, ["daemon", "status"]),
        index: Effect.gen(function* () {
          const roots = yield* coveringRoots(projectRoot);
          const checkoutRoots = worktree === null ? null : yield* coveringRoots(worktree);
          return yield* Effect.promise(() =>
            readIndexSnapshot(path.join(probeEnv.FOXDB_HOME, "fox.db"), roots, checkoutRoots).catch(
              () => ({
                projectIndex: "unavailable" as const,
                worktreeIndex: worktree === null ? null : ("unavailable" as const),
              }),
            ),
          );
        }),
      },
      { concurrency: "unbounded" },
    );
    const daemon = result.daemon?.trim();
    return {
      version: result.version,
      daemon: daemon?.startsWith("foxd running at ")
        ? ("running" as const)
        : foxd === undefined
          ? ("missing" as const)
          : daemon === "foxd not running"
            ? ("stopped" as const)
            : ("unavailable" as const),
      ...result.index,
    };
  });
  const indexProject = Effect.fn("Foxdb.indexProject")(function* (projectId: ProjectId) {
    const project = yield* projects
      .get(projectId)
      .pipe(Effect.mapError((cause) => new FoxdbIndexError({ reason: "project-lookup", cause })));
    if (Option.isNone(project)) {
      return yield* new FoxdbIndexError({ reason: "project-not-found" });
    }
    const { fox, foxd } = yield* executables;
    if (fox === undefined || foxd === undefined) {
      return yield* new FoxdbIndexError({ reason: "missing-executables" });
    }
    const result = yield* runner
      .run({
        command: fox,
        args: ["index", "."],
        cwd: project.value.workspaceRoot,
        env: {
          ...env,
          FOXDB_HOME: path.resolve(cwd, env.FOXDB_HOME ?? path.join(home, ".foxdb")),
          PATH: mergePathValues(path.dirname(foxd), env.PATH ?? env.Path ?? env.path, platform),
        },
        timeout: "5 minutes",
        maxOutputBytes: 16_384,
        outputMode: "truncate",
      })
      .pipe(Effect.mapError((cause) => new FoxdbIndexError({ reason: "index", cause })));
    if (result.code !== 0) {
      return yield* new FoxdbIndexError({ reason: "index", cause: result.code });
    }
  });
  return Foxdb.of({
    status: executables.pipe(
      Effect.flatMap(({ fox, foxd }) =>
        version(fox).pipe(
          Effect.map((detected) => ({
            fox: fox !== undefined,
            foxd: foxd !== undefined,
            version: detected,
          })),
        ),
      ),
    ),
    indexProject,
    probe,
  });
});

export const layer = Layer.effect(Foxdb, make);
