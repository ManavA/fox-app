import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type ChatUsage,
  ChatUsageError,
  type ChatUsageInput,
  type ChatUsageResult,
} from "@t3tools/contracts/chatUsage";
import { readOnly } from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerSettings from "../serverSettings.ts";
import { modelIdCandidates } from "../telemetry/ProviderDimensions.ts";
import { createOverrideRateTable, priceUsageWithCacheSavings } from "./usagePricing.ts";
import * as UsageService from "./UsageService.ts";

interface TurnRow {
  readonly threadId: ThreadId;
  readonly title: string;
  readonly endedAt: string;
  readonly usageStatus: string | null;
  readonly model: string | null;
  readonly localCommand: number | null;
  readonly inputTokens: number | null;
  readonly cachedInputTokens: number | null;
  readonly cacheCreationTokens: number | null;
  readonly outputTokens: number | null;
}

/** What the chats of Fox used, from the counts Fox itself kept of each answer. */
export class ChatUsageService extends Context.Service<
  ChatUsageService,
  { readonly read: (input: ChatUsageInput) => Effect.Effect<ChatUsageResult, ChatUsageError> }
>()("t3/usage/ChatUsageService") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const usage = yield* UsageService.UsageService;
  const settings = yield* ServerSettings.ServerSettingsService;

  const turnsOf = ({ threadId, since }: ChatUsageInput) => sql<TurnRow>`
    SELECT
      turn.thread_id AS "threadId",
      thread.title AS "title",
      turn.completed_at AS "endedAt",
      json_extract(turn.payload_json, '$.turnTokenUsage.usageStatus') AS "usageStatus",
      COALESCE(
        json_extract(turn.payload_json, '$.turnTokenUsage.models[0]'),
        json_extract(turn.payload_json, '$.model'),
        json_extract(thread.payload_json, '$.modelSelection.model')
      ) AS "model",
      json_extract(turn.payload_json, '$.turnTokenUsage.localCommand') AS "localCommand",
      json_extract(turn.payload_json, '$.turnTokenUsage.inputTokens') AS "inputTokens",
      json_extract(turn.payload_json, '$.turnTokenUsage.cachedInputTokens') AS "cachedInputTokens",
      json_extract(turn.payload_json, '$.turnTokenUsage.cacheCreationTokens')
        AS "cacheCreationTokens",
      json_extract(turn.payload_json, '$.turnTokenUsage.outputTokens') AS "outputTokens"
    FROM orchestration_v2_projection_provider_turns AS turn
    JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = turn.thread_id
    WHERE thread.deleted_at IS NULL
      AND turn.completed_at IS NOT NULL
      AND turn.thread_id NOT LIKE 'import:%'
      AND turn.thread_id NOT LIKE 'thread:import:%'
      AND ${threadId === undefined ? sql`1 = 1` : sql`turn.thread_id = ${threadId}`}
      AND ${since === undefined ? sql`1 = 1` : sql`turn.completed_at >= ${since}`}
    ORDER BY turn.completed_at
  `;

  return ChatUsageService.of({
    read: Effect.fn("ChatUsageService.read")(
      function* (input) {
        const [turns, rates, { usagePriceOverrides }] = yield* Effect.all([
          turnsOf(input).pipe(readOnly),
          usage.readRates,
          settings.getSettings,
        ]);
        const overrides = createOverrideRateTable(usagePriceOverrides);
        const costOf = (turn: TurnRow): number | null => {
          if (turn.model === null) return null;
          const inputTokens = turn.inputTokens ?? 0;
          const cached = Math.min(inputTokens, turn.cachedInputTokens ?? 0);
          const written = Math.min(inputTokens - cached, turn.cacheCreationTokens ?? 0);
          for (const model of [turn.model, ...modelIdCandidates(turn.model)]) {
            const { costSource, costUsd } = priceUsageWithCacheSavings(
              rates ?? new Map(),
              {
                model,
                totals: {
                  uncachedInputTokens: inputTokens - cached - written,
                  cachedInputTokens: cached,
                  cacheCreationTokens: written,
                  outputTokens: turn.outputTokens ?? 0,
                  reasoningTokens: 0,
                },
                speed: "standard",
                reportedCostUsd: null,
              },
              overrides,
            );
            if (costSource !== "unpriced") return costUsd;
          }
          return null;
        };
        const chats = new Map<ThreadId, ChatUsage>();
        for (const turn of turns) {
          if (turn.localCommand === 1) continue;
          const before = chats.get(turn.threadId);
          const counted = turn.usageStatus === "complete";
          const cost = counted ? costOf(turn) : null;
          chats.set(turn.threadId, {
            threadId: turn.threadId,
            title: turn.title,
            inputTokens: (before?.inputTokens ?? 0) + (turn.inputTokens ?? 0),
            cachedInputTokens: (before?.cachedInputTokens ?? 0) + (turn.cachedInputTokens ?? 0),
            outputTokens: (before?.outputTokens ?? 0) + (turn.outputTokens ?? 0),
            costUsd: cost === null ? (before?.costUsd ?? null) : (before?.costUsd ?? 0) + cost,
            partial: before?.partial === true || cost === null,
            lastAt: turn.endedAt,
          });
        }
        return {
          chats: [...chats.values()]
            .filter((chat) => chat.inputTokens + chat.outputTokens > 0)
            .toSorted((a, b) => b.lastAt.localeCompare(a.lastAt)),
        };
      },
      Effect.mapError((cause) => new ChatUsageError({ cause })),
    ),
  });
});

export const layer = Layer.effect(ChatUsageService, make);
