import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as FoxCodeGraph from "./FoxCodeGraph.ts";
import * as ProjectService from "./ProjectService.ts";

const projectId = ProjectId.make("project");
const input = { projectId, symbol: "target", relation: "callers" } as const;

const graphLayers = (
  workspaceRoot: string,
  run: ProcessRunner.ProcessRunner["Service"]["run"],
  resolveExecutable: typeof SpawnExecutableResolution.Service = (name) =>
    name === "fox" ? "/usr/bin/fox" : undefined,
) => {
  const time = "2026-01-01T00:00:00.000Z";
  return FoxCodeGraph.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        WorkspacePaths.layer,
        Layer.succeed(ProcessRunner.ProcessRunner, { run }),
        Layer.succeed(SpawnExecutableResolution, resolveExecutable),
        Layer.succeed(HostProcess.Environment, { FOXDB_HOME: workspaceRoot }),
        Layer.mock(ProjectService.ProjectService)({
          getById: (id) =>
            Effect.succeed(
              id === projectId
                ? Option.some({
                    id,
                    title: "Project",
                    workspaceRoot,
                    defaultModelSelection: null,
                    scripts: [],
                    createdAt: time,
                    updatedAt: time,
                    deletedAt: null,
                  })
                : Option.none(),
            ),
        }),
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadShell: () => Effect.succeed(null),
        }),
      ),
    ),
    Layer.provide(NodeServices.layer),
  );
};

const exited = (stdout: string): ProcessRunner.ProcessRunOutput => ({
  stdout,
  stderr: "",
  code: ChildProcessSpawner.ExitCode(0),
  timedOut: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  stdoutInvalidUtf8: false,
  stderrInvalidUtf8: false,
});

it.effect("uses the FoxDB installation directory and filters locations outside the workspace", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const temp = yield* fs.makeTempDirectoryScoped();
    const workspace = path.join(yield* fs.realPath(temp), "workspace");
    const installedFox = path.join(workspace, "bin", "fox");
    yield* fs.makeDirectory(workspace);
    const outside = path.join(temp, "elsewhere.ts");
    yield* fs.writeFileString(outside, "target()");
    yield* fs.writeFileString(path.join(workspace, "local.ts"), "target()");
    yield* fs.symlink(outside, path.join(workspace, "linked.ts"));

    const result = yield* Effect.flatMap(FoxCodeGraph.FoxCodeGraph, (graph) =>
      graph.query(input),
    ).pipe(
      Effect.provide(
        graphLayers(
          workspace,
          ({ command, args, cwd }) => {
            expect(command).toBe(installedFox);
            expect(cwd).toBe(workspace);
            return Effect.succeed(
              exited(
                args[0] === "status"
                  ? `* project [repo] ${workspace}  files=3 sections=0 milestones=0 summary_dirs=1 memory=0  indexed 0s ago in 2ms\n`
                  : `callers of ~c:d2 function target  local.ts:1
3 call sites in 3 files, certain
../elsewhere.ts (1)
  :1 escaped c:d3
linked.ts (1)
  :1 linked c:d4
local.ts (1)
  :1 local c:d5
~ tree-sitter, name-resolved
`,
              ),
            );
          },
          (name) => (name === installedFox ? name : undefined),
        ),
      ),
    );

    expect(result.target).toEqual({ name: "target", path: "local.ts", line: 1 });
    expect(result.edges).toEqual([
      { name: "local", path: "local.ts", line: 1, confidence: "certain" },
    ]);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("never queries a fallback repository and degrades without Fox", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const workspace = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
    const query = Effect.flatMap(FoxCodeGraph.FoxCodeGraph, (graph) => graph.query(input));
    const unindexed = yield* query.pipe(
      Effect.provide(
        graphLayers(workspace, ({ args }) => {
          expect(args).toEqual(["status"]);
          return Effect.succeed(
            exited(
              "* parent [repo] /different/workspace  files=3 sections=0 milestones=0 summary_dirs=1 memory=0  indexed today in 2ms\n",
            ),
          );
        }),
      ),
    );
    const noFox = yield* query.pipe(
      Effect.provide(
        graphLayers(
          workspace,
          () => Effect.die("unexpected Fox subprocess"),
          () => undefined,
        ),
      ),
    );
    expect([unindexed.status, noFox.status]).toEqual(["unindexed", "unavailable"]);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("rejects global database handles and threads outside the project before spawning", () =>
  Effect.gen(function* () {
    const graph = yield* FoxCodeGraph.FoxCodeGraph;
    for (const query of [
      { ...input, symbol: "c:+D2" },
      { ...input, threadId: ThreadId.make("unrelated-thread") },
    ]) {
      expect((yield* Effect.flip(graph.query(query)))._tag).toBe("CodeGraphError");
    }
  }).pipe(Effect.provide(graphLayers("/unused", () => Effect.die("unexpected Fox subprocess")))),
);

it.effect("follows JSON CLI cursors before returning workspace-scoped results", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const workspace = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
    yield* fs.writeFileString(path.join(workspace, "lib.py"), "def target(): pass");
    const cursors: (string | undefined)[] = [];
    const result = yield* Effect.flatMap(FoxCodeGraph.FoxCodeGraph, (graph) =>
      graph.query(input),
    ).pipe(
      Effect.provide(
        graphLayers(workspace, ({ args }) => {
          if (args[0] === "status") {
            return Effect.succeed(
              exited(
                `* project [repo] ${workspace}  files=1 sections=0 milestones=0 summary_dirs=1 memory=0  indexed today in 2ms`,
              ),
            );
          }
          const cursor = args.includes("--cursor") ? args.at(-1) : undefined;
          cursors.push(cursor);
          return Effect.succeed(
            exited(
              JSON.stringify({
                version: 1,
                target: "target",
                rel: "callers",
                matches: [{ name: "target", path: "lib.py", line: 1 }],
                ambiguous: false,
                edges: [
                  {
                    name: cursor ? "second" : "first",
                    path: "lib.py",
                    line: cursor ? 3 : 2,
                    certainty: "certain",
                    resolver: "tree-sitter",
                  },
                ],
                stale: cursor !== undefined,
                coverage: { complete: cursor === undefined, notes: [] },
                next_cursor: cursor === undefined ? 1 : null,
              }),
            ),
          );
        }),
      ),
    );
    expect(cursors).toEqual([undefined, "1"]);
    expect(result).toMatchObject({ status: "ok", stale: true, incomplete: true });
    expect(result.edges.map(({ name }) => name)).toEqual(["first", "second"]);
    expect(result.nextCursor).toBeUndefined();
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("keeps symbol suggestions when the JSON graph has no matching definition", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const workspace = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
    yield* fs.writeFileString(path.join(workspace, "lib.py"), "def target_name(): pass");
    const result = yield* Effect.flatMap(FoxCodeGraph.FoxCodeGraph, (graph) =>
      graph.query(input),
    ).pipe(
      Effect.provide(
        graphLayers(workspace, ({ args }) => {
          switch (args[0]) {
            case "status":
              return Effect.succeed(
                exited(
                  `* project [repo] ${workspace}  files=1 sections=0 milestones=0 summary_dirs=1 memory=0  indexed today in 2ms`,
                ),
              );
            case "find":
              return Effect.succeed(exited("~c:d2 function target_name  lib.py:1"));
            default:
              return Effect.succeed(
                exited(
                  JSON.stringify({
                    version: 1,
                    target: "target",
                    rel: "callers",
                    matches: [],
                    ambiguous: false,
                    edges: [],
                    stale: false,
                    coverage: { complete: false, notes: [] },
                    next_cursor: null,
                  }),
                ),
              );
          }
        }),
      ),
    );
    expect(result).toMatchObject({
      status: "not-found",
      matches: [{ name: "target_name", path: "lib.py", line: 1 }],
    });
  }).pipe(Effect.provide(NodeServices.layer)),
);
