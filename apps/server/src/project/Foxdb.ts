import type { ProjectId } from "@t3tools/contracts";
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
    readonly status: Effect.Effect<{ readonly fox: boolean; readonly foxd: boolean }>;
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

const make = Effect.gen(function* () {
  const projects = yield* ProjectStore.ProjectStoreV2;
  const runner = yield* ProcessRunner.ProcessRunner;
  const path = yield* Path.Path;
  const cwd = yield* HostProcess.WorkingDirectory;
  const env = yield* HostProcess.Environment;
  const platform = yield* HostProcess.Platform;
  const home = yield* HostProcess.HomeDirectory;
  const find = yield* makeExecutableFinder;
  const executables = Effect.all({ fox: find("fox"), foxd: find("foxd") });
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
      Effect.map(({ fox, foxd }) => ({
        fox: fox !== undefined,
        foxd: foxd !== undefined,
      })),
    ),
    indexProject,
  });
});

export const layer = Layer.effect(Foxdb, make);
