import * as Path from "effect/Path";
import { EventId, ProjectId } from "@t3tools/contracts";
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
        version: { state: "ok", path: "/usr/bin/fox", version: "0.3.0" },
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
            return Effect.succeed(processOutput("fox 0.3.0"));
          }
          expect(input).toMatchObject({
            command: "/usr/bin/fox",
            args: ["index", "."],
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
    ["fox 0.3.0\n", "ok", "0.3.0"],
    ["fox 0.10.0", "ok", "0.10.0"],
    ["fox 0.2.99", "too-old", "0.2.99"],
    ["fox 0.3.0-rc.1", "too-old", "0.3.0-rc.1"],
    ["unknown", "unreadable", null],
    [undefined, "unreadable", null],
  ] as const) {
    expect(Foxdb.readVersion("/bin/fox", output)).toEqual({ state, path: "/bin/fox", version });
  }
});

const indexedWorktreeOutput = [
  "* root [repo] /work/a project  files=3 sections=0 milestones=0 summary_dirs=0 memory=0  indexed 1m ago in 20ms",
  "  branch [repo] /work/branch  files=0 sections=0 milestones=0 summary_dirs=0 memory=0  not indexed",
  "  ready [repo] /work/ready  files=5 sections=0 milestones=0 summary_dirs=0 memory=0  indexed 5s ago in 15ms",
  "store: /data/store.db (1KB)",
].join("\n");

it.layer(
  Layer.mergeAll(
    Path.layer,
    FileSystem.layerNoop({
      realPath: (path) => Effect.succeed(path === "/work/link" ? "/work/a project" : path),
    }),
    ProjectStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
  ),
)("Foxdb project diagnostics", (it) => {
  it.effect("uses passive host probes and keeps a worktree separate from its indexed project", () =>
    Effect.gen(function* () {
      const foxdb = yield* Foxdb.Foxdb;
      expect(yield* foxdb.probe("/work/link", "/work/branch")).toEqual({
        version: { state: "ok", path: "/usr/bin/fox", version: "0.3.0" },
        daemon: "running",
        projectIndex: "indexed",
        worktreeIndex: "unindexed",
      });
    }).pipe(
      Effect.provide(Foxdb.layer),
      Effect.provideService(HostProcess.Environment, { FOXDB_HOME: "/fixture/store" }),
      Effect.provideService(HostProcess.HomeDirectory, "/fixture"),
      Effect.provideService(HostProcess.WorkingDirectory, "/app"),
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(SpawnExecutableResolution, (name) =>
        name === "fox" || name === "foxd" ? `/usr/bin/${name}` : undefined,
      ),
      Effect.provideService(ProcessRunner.ProcessRunner, {
        run: (input) => {
          expect(input.command).toBe("/usr/bin/fox");
          expect(input.env?.FOXDB_HOME).toBe("/fixture/store");
          switch (input.args.join(" ")) {
            case "--version":
              return Effect.succeed(processOutput("fox 0.3.0"));
            case "daemon status":
              return Effect.succeed(processOutput("foxd running at /fixture/socket"));
            case "status":
              expect(input.cwd).toBe("/work/link");
              return Effect.succeed(processOutput(indexedWorktreeOutput));
            default:
              return Effect.die("Unexpected FoxDB probe");
          }
        },
      }),
    ),
  );
});

it("distinguishes project roots, separately indexed worktrees, and unavailable output", () => {
  const output = indexedWorktreeOutput;
  expect(Foxdb.readIndex(output, "/work/a project")).toBe("indexed");
  expect(Foxdb.readIndex(output, "/work/branch")).toBe("unindexed");
  expect(Foxdb.readIndex(output, "/work/ready")).toBe("indexed");
  expect(Foxdb.readIndex(output, "/work/other")).toBe("unindexed");
  expect(Foxdb.readIndex("no store yet at /data/store.db", "/work/branch")).toBe("unindexed");
  expect(Foxdb.readIndex("unexpected output", "/work/branch")).toBe("unavailable");
  expect(Foxdb.readIndex(undefined, "/work/branch")).toBe("unavailable");
});
