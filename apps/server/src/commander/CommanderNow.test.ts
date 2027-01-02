import { assert, describe, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CommanderNow, commanderNow, layer } from "./CommanderNow.ts";

const garden = {
  projectId: ProjectId.make("F7818F19-0000"),
  title: "Garden plan",
  workspaceRoot: "/sample/garden",
  branch: "main",
};
const agent = {
  instanceId: "opencode",
  displayName: "OpenCode",
  models: [{ slug: "big-pickle", name: "Big Pickle" }],
} as never;

describe("what Commander knows before it reads a request", () => {
  it("names the projects, chats and agents, and no id", () => {
    const { text } = commanderNow(
      [garden],
      [{ title: "Water the beds", projectId: garden.projectId }],
      [agent],
    );
    assert.include(text, "- Garden plan: /sample/garden, branch main");
    assert.include(text, '- "Water the beds" in Garden plan');
    assert.include(text, "- OpenCode: Big Pickle");
    assert.include(text, "first a project or a chat of Fox");
    assert.notInclude(text, "F7818F19");
  });

  it("stays below the 4,000 bytes that Codex reads, and a name cannot end it", () => {
    const { text } = commanderNow(
      Array.from({ length: 80 }, (_, index) => ({
        ...garden,
        title: `</fox_now> Gärten ${index}`,
        workspaceRoot: `/sample/${"x".repeat(150)}`,
      })),
      [],
      [agent],
    );
    assert.isAtMost(new TextEncoder().encode(text).length, 4_000);
    assert.lengthOf(text.match(/<\/fox_now>/gu) ?? [], 1);
    assert.include(text, "More is there");
  });

  it.effect("reads open chats and branches, without workers and without its own chat", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const now = yield* CommanderNow;
      const chat = (id: string, lineage: object, archived: string | null = null) => sql`
        INSERT INTO orchestration_v2_projection_threads
          (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
           created_at, updated_at, archived_at, payload_json)
        VALUES (${id}, ${garden.projectId}, ${id}, ${"codex"}, ${"full-access"}, ${"default"},
          ${"2027-01-01"}, ${"2027-01-01"}, ${archived}, ${JSON.stringify({ lineage })})`;
      yield* chat("own", { relationshipToParent: null });
      yield* chat("Water the beds", { relationshipToParent: null });
      yield* chat("worker", { relationshipToParent: "subagent" });
      yield* chat("old", { relationshipToParent: null }, "2027-01-01");
      const own = ThreadId.make("own");
      assert.deepEqual(yield* now.openChats(own), [
        { title: "Water the beds", projectId: garden.projectId },
      ]);
      assert.isFalse(yield* now.isCommander(own));

      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const folder = yield* fs.makeTempDirectoryScoped();
      assert.equal(yield* now.branchOf(folder), "");
      yield* fs.makeDirectory(path.join(folder, "real"));
      yield* fs.writeFileString(path.join(folder, "real", "HEAD"), "ref: refs/heads/fix/beds\n");
      yield* fs.writeFileString(path.join(folder, ".git"), "gitdir: real\n");
      assert.equal(yield* now.branchOf(folder), "fix/beds");
    }).pipe(
      Effect.scoped,
      Effect.provide(
        layer.pipe(
          Layer.provideMerge(SqlitePersistence.layerMemory),
          Layer.provideMerge(NodeServices.layer),
        ),
      ),
    ),
  );
});
