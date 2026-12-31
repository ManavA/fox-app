import { expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../persistence/Migrations.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ChatUsageService from "./ChatUsageService.ts";
import { parseRateTable } from "./usagePricing.ts";
import * as UsageService from "./UsageService.ts";

const rates = parseRateTable({
  "priced-model": {
    input_cost_per_token: 0.001,
    cache_read_input_token_cost: 0.0001,
    output_cost_per_token: 0.002,
  },
});

const layer = ChatUsageService.layer.pipe(
  Layer.provide(ServerSettings.layerTest({})),
  Layer.provide(
    Layer.succeed(UsageService.UsageService, {
      readRates: Effect.succeed(rates),
    } as unknown as UsageService.UsageService["Service"]),
  ),
  Layer.provideMerge(
    Layer.effectDiscard(runMigrations()).pipe(
      Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
    ),
  ),
);

const addChat = Effect.fn("addChat")(function* (id: string, model: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO orchestration_v2_projection_threads
      (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
       created_at, updated_at, payload_json)
    VALUES (${id}, 'project', ${`Chat ${id}`}, 'codex', 'full-access', 'default', 'a', 'a',
      ${JSON.stringify({ modelSelection: { model } })})
  `;
});

const addTurn = Effect.fn("addTurn")(function* (
  threadId: string,
  ordinal: number,
  turnTokenUsage: object,
) {
  const sql = yield* SqlClient.SqlClient;
  const at = `2026-12-30T10:0${ordinal}:00.000Z`;
  yield* sql`
    INSERT INTO orchestration_v2_projection_provider_turns ${sql.insert({
      provider_turn_id: `${threadId}-${ordinal}`,
      provider_thread_id: `native-${threadId}`,
      thread_id: threadId,
      node_id: `node-${threadId}-${ordinal}`,
      ordinal,
      status: "completed",
      started_at: at,
      completed_at: at,
      payload_json: JSON.stringify({ turnTokenUsage }),
    })}
  `;
});

it.effect("adds up tokens and price of a chat, and says when a part is not known", () =>
  Effect.gen(function* () {
    const service = yield* ChatUsageService.ChatUsageService;
    yield* addChat("known", "priced-model");
    yield* addTurn("known", 1, {
      usageStatus: "complete",
      inputTokens: 100,
      cachedInputTokens: 40,
      outputTokens: 10,
    });
    yield* addTurn("known", 2, { usageStatus: "complete", inputTokens: 10, outputTokens: 5 });
    yield* addChat("mixed", "priced-model");
    yield* addTurn("mixed", 3, { usageStatus: "complete", inputTokens: 10, outputTokens: 0 });
    yield* addTurn("mixed", 4, { usageStatus: "partial", inputTokens: 7 });
    yield* addChat("unknown", "home-made-model");
    yield* addTurn("unknown", 5, { usageStatus: "complete", inputTokens: 10, outputTokens: 1 });

    const { chats } = yield* service.read({});
    expect(chats.map(({ threadId }) => threadId)).toEqual(["unknown", "mixed", "known"]);
    expect(chats[0]).toMatchObject({ costUsd: null, partial: true, inputTokens: 10 });
    expect(chats[1]).toMatchObject({ costUsd: 0.01, partial: true, inputTokens: 17 });
    expect(chats[2]).toMatchObject({ partial: false, inputTokens: 110, outputTokens: 15 });
    expect(chats[2]!.costUsd).toBeCloseTo(0.104, 6);

    const one = yield* service.read({ threadId: ThreadId.make("known") });
    expect(one.chats).toHaveLength(1);
    const late = yield* service.read({ since: "2026-12-30T10:05:00.000Z" });
    expect(late.chats.map(({ title }) => title)).toEqual(["Chat unknown"]);
  }).pipe(Effect.provide(layer)),
);
