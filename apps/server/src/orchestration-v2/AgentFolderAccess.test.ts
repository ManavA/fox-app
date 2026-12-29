import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../persistence/Migrations.ts";
import * as AgentFolderAccess from "./AgentFolderAccess.ts";

const layerBase = Layer.mergeAll(
  NodeSqliteClient.layer({ filename: ":memory:" }),
  NodeServices.layer,
);

it.effect("trusts a folder only while every session there ever had full access", () =>
  Effect.gen(function* () {
    yield* runMigrations();
    const access = yield* AgentFolderAccess.AgentFolderAccess;
    assert.isFalse(yield* access.alwaysFull(["/work/tree"]));
    yield* access.note(["/work/tree"], "full-access", "chat");
    yield* access.note(["/work/tree-2"], "auto-accept-edits", "chat");
    assert.isTrue(yield* access.alwaysFull(["/work/tree"]));
    assert.isFalse(yield* access.alwaysFull(["/work/tree", "/work/tree-2"]));

    // One switched to full access later still counts as limited, also after a restart.
    yield* access.note(["/work/tree"], "approval-required", "chat");
    yield* access.note(["/work/tree"], "full-access", "chat");
    assert.isFalse(yield* access.alwaysFull(["/work/tree"]));
    const restarted = yield* AgentFolderAccess.AgentFolderAccess.pipe(
      Effect.provide(Layer.fresh(AgentFolderAccess.layer)),
    );
    yield* restarted.note(["/work/tree"], "full-access", "chat");
    assert.isFalse(yield* restarted.alwaysFull(["/work/tree"]));
  }).pipe(Effect.provide(AgentFolderAccess.layer.pipe(Layer.provideMerge(layerBase)))),
);

it.effect("counts sessions above, below and behind a link to the folder", () =>
  Effect.gen(function* () {
    yield* runMigrations();
    const access = yield* AgentFolderAccess.AgentFolderAccess;
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
    for (const name of ["above/tree", "below/tree/packages", "real"]) {
      yield* fs.makeDirectory(`${root}/${name}`, { recursive: true });
    }
    yield* fs.symlink(`${root}/real`, `${root}/linked`);
    const trees = [`${root}/above/tree`, `${root}/below/tree`, `${root}/real`];
    yield* access.note(trees, "full-access", "chat");
    for (const tree of trees) assert.isTrue(yield* access.alwaysFull([tree]));
    yield* access.note(
      [`${root}/above`, `${root}/below/tree/packages`, `${root}/linked`],
      "auto",
      "chat",
    );
    for (const tree of trees) assert.isFalse(yield* access.alwaysFull([tree]));
  }).pipe(
    Effect.scoped,
    Effect.provide(AgentFolderAccess.layer.pipe(Layer.provideMerge(layerBase))),
  ),
);

it.effect("counts folders from before the record as limited", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 202 });
    yield* sql`
      INSERT INTO orchestration_v2_projection_checkpoint_scopes
        (scope_id, thread_id, run_id, node_id, parent_scope_id, provider_thread_id, kind,
          ordinal_within_parent, advances_app_run_count, created_at, payload_json)
      VALUES ('scope', 'thread', NULL, 'node', NULL, NULL, 'manual', 1, 0, '', '{"cwd":"/old/tree"}')
    `;
    yield* runMigrations();
    const access = yield* AgentFolderAccess.AgentFolderAccess;
    yield* access.note(["/old/tree", "/new/tree"], "full-access", "chat");
    assert.isFalse(yield* access.alwaysFull(["/old/tree"]));
    assert.isTrue(yield* access.alwaysFull(["/new/tree"]));
  }).pipe(Effect.provide(AgentFolderAccess.layer.pipe(Layer.provideMerge(layerBase)))),
);
