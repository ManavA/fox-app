import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";

const model = { instanceId: "codex", model: "gpt-5.5" };

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("223_BotRoutines", (it) => {
  it.effect("makes the chat that was the Commander by its name the Commander Bot", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 221 });
      const chat = (
        id: string,
        more: { title?: string; pinnedAt?: string | null; archivedAt?: string },
      ) =>
        sql`INSERT INTO orchestration_v2_projection_threads ${sql.insert({
          thread_id: id,
          project_id: "shop",
          title: more.title ?? "Commander",
          default_provider: "codex",
          runtime_mode: "auto-accept-edits",
          interaction_mode: "default",
          created_at: `2026-12-30T00:00:0${id}.000Z`,
          updated_at: "2026-12-30T00:00:00.000Z",
          archived_at: more.archivedAt ?? null,
          payload_json: JSON.stringify({
            pinnedAt: more.pinnedAt === undefined ? "2026-12-30T00:00:00.000Z" : more.pinnedAt,
            modelSelection: model,
          }),
        })}`;
      yield* chat("1", { archivedAt: "2026-12-30T00:00:00.000Z" });
      yield* chat("2", { pinnedAt: null });
      yield* chat("3", { title: "Commander notes" });
      yield* chat("4", {});
      yield* chat("5", {});

      yield* runMigrations({ toMigrationInclusive: 223 });

      const bots = yield* sql`
        SELECT kind, home_thread_id, model_json, runtime_mode, project_id, state FROM bots
      `;
      assert.deepEqual(bots, [
        {
          kind: "commander",
          home_thread_id: "4",
          model_json: JSON.stringify(model),
          runtime_mode: "auto-accept-edits",
          project_id: "shop",
          state: "on",
        },
      ]);
      assert.deepEqual(yield* sql`SELECT * FROM bot_chats`, [
        { thread_id: "4", bot_id: "commander", task_id: null },
      ]);
    }),
  );
});
