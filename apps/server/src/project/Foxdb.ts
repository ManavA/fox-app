import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { FoxdbDiagnostics, FoxdbVersion } from "@t3tools/contracts/rpc";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { mergePathValues, SpawnExecutableResolution } from "@t3tools/shared/shell";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProcessRunner from "../processRunner.ts";

export const FOXDB_MCP_TOOL_REQUEST = [
  {
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "fox", version: "1" },
    },
  },
  { method: "notifications/initialized" },
  { id: 2, method: "tools/list" },
]
  .map((message) => `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`)
  .join("");

export const foxdbMcpAnswers = (stdout: string | undefined) =>
  stdout?.includes('"fox_find"') === true;

export class FoxdbIndexError extends Schema.TaggedError<FoxdbIndexError>()("FoxdbIndexError", {
  reason: Schema.Literals(["missing-executables", "project-not-found", "project-lookup", "index"]),
  /** What fox itself said, for the person who asked for the index. */
  detail: Schema.optional(Schema.String),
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
        return this.detail || "FoxDB could not index the project.";
    }
  }
}

const lastLine = (output: string) =>
  output.trimEnd().split("\n").at(-1)?.trim().slice(0, 300) ?? "";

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
      readonly storePath: string;
      readonly version: FoxdbVersion;
    }>;
    readonly probe: (
      projectRoot: string,
      worktree: string | null,
    ) => Effect.Effect<
      Pick<
        FoxdbDiagnostics,
        | "version"
        | "daemon"
        | "projectIndex"
        | "worktreeIndex"
        | "projectIndexHint"
        | "worktreeIndexHint"
      >
    >;
    readonly indexProject: (projectId: ProjectId) => Effect.Effect<void, FoxdbIndexError>;
  }
>()("t3/project/Foxdb") {}

export const makeStoreHome = Effect.gen(function* () {
  const env = yield* HostProcess.Environment;
  const cwd = yield* HostProcess.WorkingDirectory;
  const home = yield* HostProcess.HomeDirectory;
  const path = yield* Path.Path;
  return () => path.resolve(cwd, env.FOXDB_HOME ?? path.join(home, ".foxdb"));
});

export const makeExecutableFinder = Effect.gen(function* () {
  const resolve = yield* SpawnExecutableResolution;
  const env = yield* HostProcess.Environment;
  const cwd = yield* HostProcess.WorkingDirectory;
  const platform = yield* HostProcess.Platform;
  const storeHome = yield* makeStoreHome;
  const path = yield* Path.Path;
  return Effect.fn("Foxdb.findExecutable")((name: "fox" | "foxd") =>
    Effect.tryPromise({
      try: async () => {
        const installed = path.join(storeHome(), "bin", name);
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
    Number(minor) > 4 ||
    (Number(minor) === 4 && (prerelease === undefined || Number(patch) > 0));
  return { state: supported ? "ok" : "too-old", path: executable, version };
};

const WorkspaceStatus = Schema.Struct({
  version: Schema.Literal(1),
  fox_version: Schema.String,
  indexed: Schema.Boolean,
  root: Schema.NullOr(Schema.String),
  busy: Schema.optionalKey(Schema.Boolean),
  store: Schema.Struct({
    migration_needed: Schema.Boolean,
    /** Null when there is no store yet. */
    schema: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  }),
  daemon: Schema.Struct({ running: Schema.Boolean }),
});
export const decodeWorkspaceStatus = Schema.decodeUnknownOption(
  Schema.fromJsonString(WorkspaceStatus),
);

const usableStdout = (result: ProcessRunner.ProcessRunOutput | undefined) =>
  result?.code === 0 && !result.timedOut && !result.stdoutTruncated && !result.stdoutInvalidUtf8
    ? result.stdout
    : undefined;

const workspaceIndex = (status: {
  readonly report: typeof WorkspaceStatus.Type | undefined;
  readonly busy: boolean;
}): { state: FoxdbDiagnostics["projectIndex"]; hint?: FoxdbDiagnostics["projectIndexHint"] } => {
  if (status.busy || status.report?.busy) return { state: "unavailable", hint: "busy" };
  if (status.report?.store.migration_needed)
    return { state: "unavailable", hint: "migration-needed" };
  if (status.report === undefined) return { state: "unavailable" };
  return { state: status.report.indexed && status.report.root !== null ? "indexed" : "unindexed" };
};

const make = Effect.gen(function* () {
  const projects = yield* ProjectStore.ProjectStoreV2;
  const runner = yield* ProcessRunner.ProcessRunner;
  const path = yield* Path.Path;
  const cwd = yield* HostProcess.WorkingDirectory;
  const env = yield* HostProcess.Environment;
  const platform = yield* HostProcess.Platform;
  const storeHome = yield* makeStoreHome;
  const find = yield* makeExecutableFinder;
  const executables = Effect.all({ fox: find("fox"), foxd: find("foxd") });

  const runProbe = (executable: string | undefined, args: ReadonlyArray<string>) =>
    executable === undefined
      ? Effect.undefined
      : Effect.suspend(() =>
          runner
            .run({
              command: executable,
              args,
              cwd,
              env: { ...env, FOXDB_HOME: storeHome() },
              timeout: "3 seconds",
              maxOutputBytes: 65_536,
              outputMode: "truncate",
            })
            .pipe(Effect.orElseSucceed(() => undefined)),
        );
  const version = (fox: string | undefined) =>
    runProbe(fox, ["--version"]).pipe(
      Effect.map((result) => readVersion(fox, usableStdout(result))),
    );
  const workspaceStatus = (fox: string | undefined, workspace: string) =>
    runProbe(fox, [
      "status",
      "--workspace",
      path.resolve(cwd, workspace),
      "--read-only",
      "--json",
    ]).pipe(
      Effect.map((result) => {
        const stdout = usableStdout(result);
        const stderr =
          result &&
          result.code !== null &&
          result.code !== 0 &&
          !result.timedOut &&
          !result.stderrTruncated &&
          !result.stderrInvalidUtf8
            ? result.stderr
            : "";
        return {
          report: Option.getOrUndefined(decodeWorkspaceStatus(stdout)),
          busy: /^(?:fox: )?store is busy\b/m.test(stderr),
          legacy:
            /^(?:no store yet at |store: )/m.test(stdout ?? "") ||
            /(?:unknown|unrecognized|unexpected|unsupported|invalid)[^\n]*--(?:read-only|workspace|json)\b/i.test(
              stderr,
            ),
        };
      }),
    );
  const probe = Effect.fn("Foxdb.probe")(function* (projectRoot: string, worktree: string | null) {
    const { fox, foxd } = yield* executables;
    const { project, checkout } = yield* Effect.all(
      {
        project: workspaceStatus(fox, projectRoot),
        checkout: worktree === null ? Effect.undefined : workspaceStatus(fox, worktree),
      },
      { concurrency: "unbounded" },
    );
    const report = project.report ?? checkout?.report;
    const { detected, running } = report
      ? { detected: readVersion(fox, `fox ${report.fox_version}`), running: report.daemon.running }
      : yield* Effect.all(
          {
            detected: version(fox),
            running: runProbe(fox, ["daemon", "status"]).pipe(
              Effect.map((result) => {
                const status = usableStdout(result)?.trim();
                if (status?.startsWith("foxd running at ")) return true;
                if (status === "foxd not running") return false;
                return undefined;
              }),
            ),
          },
          { concurrency: "unbounded" },
        );
    const legacy = report === undefined && (project.legacy || checkout?.legacy);
    const projectIndex = workspaceIndex(project);
    const worktreeIndex = checkout === undefined ? null : workspaceIndex(checkout);
    return {
      version: legacy ? { ...detected, state: "too-old" as const } : detected,
      daemon: running
        ? ("running" as const)
        : foxd === undefined
          ? ("missing" as const)
          : running === false
            ? ("stopped" as const)
            : ("unavailable" as const),
      projectIndex: projectIndex.state,
      worktreeIndex: worktreeIndex?.state ?? null,
      ...(projectIndex.hint === undefined ? {} : { projectIndexHint: projectIndex.hint }),
      ...(worktreeIndex?.hint === undefined ? {} : { worktreeIndexHint: worktreeIndex.hint }),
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
        args: ["index", ".", "--no-global"],
        cwd: project.value.workspaceRoot,
        env: {
          ...env,
          FOXDB_HOME: storeHome(),
          PATH: mergePathValues(path.dirname(foxd), env.PATH ?? env.Path ?? env.path, platform),
        },
        timeout: "5 minutes",
        maxOutputBytes: 16_384,
        outputMode: "truncate",
      })
      .pipe(Effect.mapError((cause) => new FoxdbIndexError({ reason: "index", cause })));
    if (result.code !== 0) {
      return yield* new FoxdbIndexError({
        reason: "index",
        detail: lastLine(result.stderr) || lastLine(result.stdout),
        cause: result.code,
      });
    }
  });
  return Foxdb.of({
    status: executables.pipe(
      Effect.flatMap(({ fox, foxd }) =>
        version(fox).pipe(
          Effect.map((detected) => ({
            fox: fox !== undefined,
            foxd: foxd !== undefined,
            storePath: storeHome(),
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
