// oxlint-disable effecttsgo/node-builtin-import -- the programs are real ones, started as agents start them
import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { AgentScope } from "@t3tools/shared/AgentScope";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import type { FolderProgram } from "../process/folderPrograms.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import * as ProcessRunner from "../processRunner.ts";
import { AgentFolderAccess } from "./AgentFolderAccess.ts";
import * as FolderPrograms from "./FolderPrograms.ts";

const program = (pid: number, more: Partial<FolderProgram> = {}): FolderProgram => ({
  pid,
  startedAt: "1",
  name: `program ${pid}`,
  certain: true,
  hasChild: false,
  ...more,
});
// No process can have this number.
const NOBODY = 2 ** 30;

describe("FolderPrograms", () => {
  it.effect("names the program inside a sandbox, not the sandbox", () =>
    Effect.gen(function* () {
      const programs = yield* FolderPrograms.makeWithScan(() =>
        Effect.succeed([program(NOBODY, { hasChild: true }), program(NOBODY + 1)]),
      );
      assert.deepEqual(yield* programs.running(["/work"]), [`program ${NOBODY + 1}`]);
      const refused = yield* Effect.flip(programs.prepare(["/work"], { stop: false }));
      assert.deepEqual(refused.programs, [`program ${NOBODY + 1}`]);
    }),
  );

  it.effect("does not stop a program that may be the person's, but refuses", () =>
    Effect.gen(function* () {
      const programs = yield* FolderPrograms.makeWithScan(() =>
        Effect.succeed([program(NOBODY, { certain: false })]),
      );
      const refused = yield* Effect.flip(programs.end(["/work"], { all: false }));
      assert.deepEqual(refused.programs, [`program ${NOBODY}`]);
    }),
  );

  it.effect("refuses when the computer cannot tell what runs", () =>
    Effect.gen(function* () {
      const programs = yield* FolderPrograms.makeWithScan(() => Effect.undefined);
      assert.deepEqual((yield* Effect.flip(programs.end(["/work"], { all: true }))).programs, []);
      assert.deepEqual(
        (yield* Effect.flip(programs.prepare(["/work"], { stop: false }))).programs,
        [],
      );
    }),
  );

  it.effect("does not move a checkout an agent works in, also when it may stop programs", () =>
    Effect.gen(function* () {
      const programs = yield* FolderPrograms.makeWithScan(
        () => Effect.succeed([]),
        () => Effect.succeed(["Fix the build"]),
      );
      const refused = yield* Effect.flip(programs.prepare(["/work"], { stop: true }));
      assert.deepEqual(refused.chats, ["Fix the build"]);
      yield* programs.end(["/work"], { all: false });
    }),
  );

  it.effect("looks again after an empty list", () =>
    Effect.gen(function* () {
      const lists = [[], [program(NOBODY, { certain: false })]];
      const programs = yield* FolderPrograms.makeWithScan(() => Effect.succeed(lists.shift()));
      yield* Effect.flip(programs.prepare(["/work"], { stop: false }));
    }),
  );

  it.effect("asks nothing where every agent had full access", () =>
    Effect.gen(function* () {
      const programs = yield* FolderPrograms.makeWithScan(() => Effect.die("looked"));
      yield* programs.end(["/work"], { all: true });
      yield* programs.prepare(["/work"], { stop: false });
      assert.deepEqual(yield* programs.running(["/work"]), []);
    }).pipe(
      Effect.provideService(AgentFolderAccess, {
        note: () => Effect.void,
        alwaysFull: () => Effect.succeed(true),
      }),
    ),
  );
});

it.effect("does not move a checkout while a chat works in it, above it or below it", () =>
  Effect.gen(function* () {
    yield* runMigrations();
    const sql = yield* SqlClient.SqlClient;
    const now = "2026-01-01T00:00:00.000Z";
    yield* sql`INSERT INTO projection_projects ${sql.insert({
      project_id: "shop",
      title: "Shop",
      workspace_root: "/nowhere/shop",
      scripts_json: "[]",
      created_at: now,
      updated_at: now,
    })}`;
    const chats = [
      ["In the project", null, "running"],
      ["In a worktree", "/nowhere/tree/app", "waiting"],
      ["Finished", "/nowhere/done", "completed"],
    ] as const;
    for (const [title, worktreePath, status] of chats) {
      yield* sql`INSERT INTO orchestration_v2_projection_threads ${sql.insert({
        thread_id: title,
        project_id: "shop",
        title,
        default_provider: "codex",
        runtime_mode: "auto-accept-edits",
        interaction_mode: "default",
        created_at: now,
        updated_at: now,
        payload_json: JSON.stringify({ worktreePath }),
      })}`;
      yield* sql`INSERT INTO orchestration_v2_projection_runs ${sql.insert({
        run_id: title,
        thread_id: title,
        ordinal: 1,
        provider: "codex",
        status,
        requested_at: now,
        payload_json: "{}",
      })}`;
    }
    const { prepare } = yield* FolderPrograms.FolderPrograms;
    const busy = (folder: string) =>
      prepare([folder], { stop: false }).pipe(
        Effect.match({ onFailure: ({ chats }) => chats, onSuccess: () => [] }),
      );
    assert.deepEqual(yield* busy("/nowhere/shop"), ["In the project"]);
    assert.deepEqual(yield* busy("/nowhere/shop/packages"), ["In the project"]);
    assert.deepEqual(yield* busy("/nowhere/tree"), ["In a worktree"]);
    assert.deepEqual(yield* busy("/nowhere/done"), []);
  }).pipe(
    Effect.provide(
      FolderPrograms.layer.pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            Layer.succeed(AgentScope, {
              ...AgentScope.defaultValue(),
              agentProcesses: Effect.succeed([]),
            }),
            ProcessRunner.layer,
            ServerConfig.layerTest(process.cwd(), { prefix: "folder-programs-" }),
            NodeSqliteClient.layer({ filename: ":memory:" }),
          ),
        ),
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
  ),
);

// Fails where bwrap is missing, so also outside Linux.
const canSandbox =
  NodeChildProcess.spawnSync("bwrap", ["--ro-bind", "/", "/", "true"]).status === 0;

describe.skipIf(!canSandbox)("FolderPrograms with real sandboxes", () => {
  it.live("ends a sandboxed program that ignores SIGTERM, and only in its folder", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      yield* runMigrations();
      const root = yield* fileSystem.realPath(
        yield* fileSystem.makeTempDirectoryScoped({ prefix: "folder-programs-" }),
      );
      const children: Array<NodeChildProcess.ChildProcess> = [];
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          for (const child of children) child.kill("SIGKILL");
        }),
      );
      const start = Effect.fnUntraced(function* (folder: string) {
        yield* fileSystem.makeDirectory(folder);
        const loop = "while :; do echo x >> beat; sleep 0.02; done";
        const script = `echo x > beat; trap "" TERM; (trap "" TERM; ${loop}) & echo ready; wait`;
        const sandbox = ["--unshare-pid", "--die-with-parent", "--ro-bind", "/", "/"];
        const child = NodeChildProcess.spawn(
          "bwrap",
          [...sandbox, "--bind", folder, folder, "--chdir", folder, "sh", "-c", script],
          { stdio: ["ignore", "pipe", "ignore"] },
        );
        children.push(child);
        yield* Effect.promise(() => NodeEvents.EventEmitter.once(child.stdout, "data"));
        return child.pid!;
      });
      const work = yield* start(`${root}/work`);
      const other = yield* start(`${root}/other`);
      const below = (pid: number): ReadonlyArray<number> => {
        const { stdout } = NodeChildProcess.spawnSync("pgrep", ["-P", String(pid)], {
          encoding: "utf8",
        });
        return [pid, ...stdout.split("\n").filter(Boolean).map(Number).flatMap(below)];
      };
      const scoped = [...below(work), ...below(other)];
      const programs = yield* Effect.service(FolderPrograms.FolderPrograms).pipe(
        Effect.provide(
          FolderPrograms.layer.pipe(
            Layer.provide(
              Layer.succeed(AgentScope, {
                ...AgentScope.defaultValue(),
                agentProcesses: Effect.succeed(scoped),
              }),
            ),
          ),
        ),
      );
      const beat = (name: string) =>
        Effect.callback<void>((resume) => {
          const watcher = NodeFS.watch(`${root}/${name}/beat`, () => {
            watcher.close();
            resume(Effect.void);
          });
        });
      yield* beat("work");
      yield* beat("other");
      const size = (name: string) => NodeFS.statSync(`${root}/${name}/beat`).size;
      assert.lengthOf(yield* programs.running([`${root}/work`]), 1);

      yield* programs.end([`${root}/work`], { all: false });
      const [ended, alive] = [size("work"), size("other")];
      yield* beat("other");

      assert.equal(size("work"), ended);
      assert.isAbove(size("other"), alive);
      assert.deepEqual(yield* programs.running([`${root}/work`]), []);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(
          ProcessRunner.layer,
          ServerConfig.layerTest(process.cwd(), { prefix: "folder-programs-" }),
          NodeSqliteClient.layer({ filename: ":memory:" }),
        ).pipe(Layer.provideMerge(NodeServices.layer)),
      ),
    ),
  );
});
