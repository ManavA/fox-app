import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as FoxCodeGraph from "./FoxCodeGraph.ts";
import { exited, layerFoxWorkspace, projectId, statusJson } from "./FoxWorkspace.testkit.ts";

const input = { projectId, symbol: "target", relation: "callers" } as const;

const graphLayers = (...args: Parameters<typeof layerFoxWorkspace>) =>
  FoxCodeGraph.layer.pipe(Layer.provide(layerFoxWorkspace(...args)));

const graphJson = (fields: object) =>
  JSON.stringify({
    version: 1,
    target: "target",
    rel: "callers",
    matches: [{ handle: "c:d2", name: "target", path: "local.ts", line: 1 }],
    ambiguous: false,
    edges: [],
    stale: false,
    coverage: { complete: true, notes: [] },
    next_cursor: null,
    ...fields,
  });
const edge = (name: string, path: string, line = 1) => ({
  name,
  path,
  line,
  certainty: "certain",
  resolver: "tree-sitter",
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
                  ? statusJson(workspace)
                  : graphJson({
                      edges: [
                        edge("escaped", "../elsewhere.ts"),
                        edge("linked", "linked.ts"),
                        edge("local", "local.ts"),
                      ],
                    }),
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
          expect(args[0]).toBe("status");
          return Effect.succeed(exited(statusJson("/different/workspace")));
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
    // foxd keeps the store busy, so only Git can tell a linked worktree from the main checkout.
    const busyWorktree = yield* query.pipe(
      Effect.provide(
        graphLayers(workspace, ({ command, args }) =>
          command === "git"
            ? Effect.succeed(exited("\n/repo/.git/worktrees/x\n/repo/.git\n"))
            : args[0] === "--version"
              ? Effect.succeed(exited("fox 0.4.0"))
              : args[0] === "status"
                ? Effect.succeed(exited("", 1, "fox: store is busy"))
                : Effect.die("unexpected Fox query"),
        ),
      ),
    );
    expect([unindexed.status, noFox.status, busyWorktree.status]).toEqual([
      "unindexed",
      "unavailable",
      "unavailable",
    ]);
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
            return Effect.succeed(exited(statusJson(workspace)));
          }
          const cursor = args.includes("--cursor") ? args.at(-1) : undefined;
          cursors.push(cursor);
          return Effect.succeed(
            exited(
              graphJson({
                matches: [{ name: "target", path: "lib.py", line: 1 }],
                edges: [edge(cursor ? "second" : "first", "lib.py", cursor ? 3 : 2)],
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
              return Effect.succeed(exited(statusJson(workspace)));
            case "find":
              return Effect.succeed(exited("~c:d2 function target_name  lib.py:1"));
            default:
              return Effect.succeed(exited(graphJson({ matches: [] })));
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
