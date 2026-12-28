import * as Path from "effect/Path";
import { EventId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as Foxdb from "./Foxdb.ts";

it.layer(Path.layer)("Foxdb executable detection", (it) => {
  it.effect("checks PATH and the installer directory without running either executable", () =>
    Effect.gen(function* () {
      expect(yield* Foxdb.findExecutable("fox")).toBe("/usr/local/bin/fox");
      expect(yield* Foxdb.findExecutable("foxd")).toBe("/home/fox/.foxdb/bin/foxd");
    }).pipe(
      Effect.provideService(HostProcess.HomeDirectory, "/home/fox"),
      Effect.provideService(HostProcess.WorkingDirectory, "/app"),
      Effect.provideService(HostProcess.Environment, {}),
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(SpawnExecutableResolution, (name) =>
        name === "fox"
          ? "/usr/local/bin/fox"
          : name === "/home/fox/.foxdb/bin/foxd"
            ? name
            : undefined,
      ),
    ),
  );
});

const processOutput = (stdout: string) => ({
  stdout,
  stderr: "",
  code: ChildProcessSpawner.ExitCode(0),
  timedOut: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  stdoutInvalidUtf8: false,
  stderrInvalidUtf8: false,
});

const projectId = ProjectId.make("foxdb-index");
const at = "2026-11-30T00:00:00.000Z";
const registerProject = Effect.gen(function* () {
  const projects = yield* ProjectStore.ProjectStoreV2;
  yield* projects.apply({
    sequence: 1,
    eventId: EventId.make("foxdb-index"),
    aggregateKind: "project",
    aggregateId: projectId,
    occurredAt: at,
    commandId: null,
    causationEventId: null,
    correlationId: null,
    metadata: {},
    type: "project.created",
    payload: {
      projectId,
      title: "FoxDB project",
      workspaceRoot: "/work/a project",
      defaultModelSelection: null,
      scripts: [],
      createdAt: at,
      updatedAt: at,
    },
  });
});

it.layer(
  Layer.mergeAll(
    Path.layer,
    FileSystem.layerNoop({}),
    ProjectStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
  ),
)("Foxdb indexing", (it) => {
  it.effect("runs fox in the registered project with the detected daemon on PATH", () =>
    Effect.gen(function* () {
      expect.assertions(3);
      yield* registerProject;
      const foxdb = yield* Foxdb.Foxdb;
      expect(yield* foxdb.status).toEqual({
        fox: true,
        foxd: true,
        storePath: "/home/fox/.foxdb",
        version: { state: "ok", path: "/usr/bin/fox", version: "0.4.0" },
      });
      yield* foxdb.indexProject(projectId);
    }).pipe(
      Effect.provide(Foxdb.layer),
      Effect.provideService(HostProcess.Environment, { PATH: "/usr/bin" }),
      Effect.provideService(HostProcess.HomeDirectory, "/home/fox"),
      Effect.provideService(HostProcess.WorkingDirectory, "/app"),
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(SpawnExecutableResolution, (name) =>
        name === "fox" ? "/usr/bin/fox" : name === "/home/fox/.foxdb/bin/foxd" ? name : undefined,
      ),
      Effect.provideService(ProcessRunner.ProcessRunner, {
        run: (input) => {
          if (input.args[0] === "--version") {
            expect(input.command).toBe("/usr/bin/fox");
            return Effect.succeed(processOutput("fox 0.4.0"));
          }
          expect(input).toMatchObject({
            command: "/usr/bin/fox",
            args: ["index", ".", "--no-global"],
            cwd: "/work/a project",
            env: { FOXDB_HOME: "/home/fox/.foxdb", PATH: "/home/fox/.foxdb/bin:/usr/bin" },
          });
          return Effect.succeed(processOutput(""));
        },
      }),
    ),
  );
});

it("classifies the installed Fox version", () => {
  expect(Foxdb.readVersion(undefined, undefined)).toEqual({
    state: "missing",
    path: null,
    version: null,
  });
  for (const [output, state, version] of [
    ["fox 0.4.0\n", "ok", "0.4.0"],
    ["fox 0.10.0", "ok", "0.10.0"],
    ["fox 0.3.99", "too-old", "0.3.99"],
    ["fox 0.4.0-rc.1", "too-old", "0.4.0-rc.1"],
    ["fox 0.4.0+build..1", "unreadable", null],
    ["fox 0.4.1-01", "unreadable", null],
    ["fox 0.4.1-01a+build.01", "ok", "0.4.1-01a+build.01"],
    ["unknown", "unreadable", null],
    [undefined, "unreadable", null],
  ] as const) {
    expect(Foxdb.readVersion("/bin/fox", output)).toEqual({ state, path: "/bin/fox", version });
  }
});

const indexedReport = {
  version: 1,
  fox_version: "0.4.1",
  indexed: true,
  root: "/work/a project",
  daemon: { running: true },
  store: { migration_needed: false },
};
const projectRoot = "/work/a project";
const worktree = "/work/a project-branch";
const jsonOutput = (value: unknown) => processOutput(JSON.stringify(value));
const failedOutput = (stderr: string) => ({
  ...processOutput(""),
  code: ChildProcessSpawner.ExitCode(1),
  stderr,
});
const diagnose = (
  projectOutput: ProcessRunner.ProcessRunOutput,
  worktreeOutput: ProcessRunner.ProcessRunOutput | null = null,
  daemonOutput = "",
) =>
  Effect.flatMap(Foxdb.Foxdb, (foxdb) =>
    foxdb.probe(projectRoot, worktreeOutput === null ? null : worktree),
  ).pipe(
    Effect.provide(Foxdb.layer),
    Effect.provideService(HostProcess.Environment, { FOXDB_HOME: "/fixture/fox home" }),
    Effect.provideService(HostProcess.HomeDirectory, "/fixture"),
    Effect.provideService(HostProcess.WorkingDirectory, "/app"),
    Effect.provideService(HostProcess.Platform, "linux"),
    Effect.provideService(SpawnExecutableResolution, (name) =>
      name === "fox" || name === "foxd" ? `/usr/bin/${name}` : undefined,
    ),
    Effect.provideService(ProcessRunner.ProcessRunner, {
      run: (input) => {
        if (input.args[0] === "--version") return Effect.succeed(processOutput("fox 0.4.0"));
        if (input.args[0] === "daemon") {
          expect(input.args).toEqual(["daemon", "status"]);
          return Effect.succeed(processOutput(daemonOutput));
        }
        const workspace = input.args[2] === projectRoot ? projectRoot : worktree;
        expect(input).toMatchObject({
          command: "/usr/bin/fox",
          args: ["status", "--workspace", workspace, "--read-only", "--json"],
          env: { FOXDB_HOME: "/fixture/fox home" },
          timeout: "3 seconds",
          maxOutputBytes: 65_536,
        });
        if (workspace === projectRoot) return Effect.succeed(projectOutput);
        if (worktreeOutput === null) return Effect.die("Unexpected worktree probe");
        return Effect.succeed(worktreeOutput);
      },
    }),
  );

it.layer(
  Layer.mergeAll(
    Path.layer,
    FileSystem.layerNoop({}),
    ProjectStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
  ),
)("Foxdb project diagnostics", (it) => {
  it.effect("uses the versioned status of each checkout independently", () =>
    Effect.gen(function* () {
      expect(
        yield* diagnose(
          jsonOutput(indexedReport),
          jsonOutput({ ...indexedReport, indexed: false, root: null }),
        ),
      ).toEqual({
        version: { state: "ok", path: "/usr/bin/fox", version: "0.4.1" },
        daemon: "running",
        projectIndex: "indexed",
        worktreeIndex: "unindexed",
      });
    }),
  );
  it.effect("reports an old version when Fox ignores or rejects the flags", () =>
    Effect.gen(function* () {
      for (const output of [
        processOutput("no store yet at /fixture/fox home/fox.db"),
        failedOutput("error: unexpected argument '--read-only' found"),
      ]) {
        expect(yield* diagnose(output, null, "foxd running at /fixture/socket")).toMatchObject({
          daemon: "running",
          version: { state: "too-old", path: "/usr/bin/fox", version: "0.4.0" },
          projectIndex: "unavailable",
          worktreeIndex: null,
        });
      }
    }),
  );
  it.effect("reports busy and migration hints for the affected checkouts", () =>
    Effect.gen(function* () {
      expect(
        yield* diagnose(
          failedOutput("fox: store is busy; retry when SQLite journals clear"),
          jsonOutput({ ...indexedReport, store: { migration_needed: true } }),
        ),
      ).toMatchObject({
        projectIndex: "unavailable",
        projectIndexHint: "busy",
        worktreeIndex: "unavailable",
        worktreeIndexHint: "migration-needed",
        daemon: "running",
      });
      expect(yield* diagnose(jsonOutput({ ...indexedReport, busy: true }))).toMatchObject({
        projectIndex: "unavailable",
        projectIndexHint: "busy",
      });
    }),
  );
  it.effect("keeps failed, malformed, future, and truncated reports unavailable", () =>
    Effect.gen(function* () {
      for (const output of [
        failedOutput("fox: permission denied"),
        processOutput("{bad JSON"),
        jsonOutput({ ...indexedReport, version: 2 }),
        { ...jsonOutput(indexedReport), stdoutTruncated: true },
        { ...jsonOutput(indexedReport), timedOut: true },
      ]) {
        expect(yield* diagnose(output)).toMatchObject({
          version: { state: "ok", version: "0.4.0" },
          projectIndex: "unavailable",
          worktreeIndex: null,
          daemon: "unavailable",
        });
      }
    }),
  );
});
