import * as Path from "effect/Path";
import { EventId, ProjectId } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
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
  Layer.merge(Path.layer, ProjectStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory))),
)("Foxdb indexing", (it) => {
  it.effect("runs fox in the registered project with the detected daemon on PATH", () =>
    Effect.gen(function* () {
      expect.assertions(2);
      yield* registerProject;
      const foxdb = yield* Foxdb.Foxdb;
      expect(yield* foxdb.status).toEqual({ fox: true, foxd: true });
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
          expect(input).toMatchObject({
            command: "/usr/bin/fox",
            args: ["index", "."],
            cwd: "/work/a project",
            env: { FOXDB_HOME: "/home/fox/.foxdb", PATH: "/home/fox/.foxdb/bin:/usr/bin" },
          });
          return Effect.succeed({
            stdout: "",
            stderr: "",
            code: ChildProcessSpawner.ExitCode(0),
            timedOut: false,
            stdoutTruncated: false,
            stderrTruncated: false,
            stdoutInvalidUtf8: false,
            stderrInvalidUtf8: false,
          });
        },
      }),
    ),
  );
});
