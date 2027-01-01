import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { act, createProject, layerBots, profile } from "../../../../testkit/BotFixtures.ts";
import * as Bots from "../../../bots/Bots.ts";
import * as SqlitePersistence from "../../../persistence/Sqlite.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as BotHandlers from "./handlers.ts";
import { BotToolkit } from "./tools.ts";

const noteFrom = (threadId: ThreadId | undefined) =>
  Effect.gen(function* () {
    const toolkit = yield* BotToolkit;
    const parts = yield* toolkit
      .handle("t3_bot_note", { text: "Reported 1.4." })
      .pipe(Stream.unwrap, Stream.runCollect);
    return parts.at(-1)?.result;
  }).pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(BotHandlers.layer).pipe(
        Layer.provideMerge(
          Layer.merge(
            McpToolAccessTestkit.liveThreadsLayer,
            Layer.succeed(McpInvocationContext.McpInvocationContext, {
              environmentId: EnvironmentId.make("environment:bots"),
              requestNamespace: "provider:bots",
              thread:
                threadId === undefined
                  ? undefined
                  : {
                      threadId,
                      providerSessionId: "provider:bots",
                      providerInstanceId: ProviderInstanceId.make("codex"),
                    },
              client: undefined,
              capabilities: new Set(["orchestration"] as const),
              issuedAt: 0,
            }),
          ),
        ),
      ),
    ),
  );

it.effect("a note goes to the Bot of the calling chat, and other callers are refused", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* Effect.gen(function* () {
      yield* createProject;
      const bot = (yield* act({ action: "make", key: "one", profile }))!;
      for (const caller of [ThreadId.make("thread:other"), undefined])
        expect(yield* noteFrom(caller)).toMatchObject({ _tag: "OrchestratorMcpFailure" });
      expect(yield* noteFrom(bot.homeThreadId)).toEqual({ kept: true });
      const bots = yield* Bots.Bots;
      expect((yield* bots.list)[0]!.recentNotes).toMatchObject([
        { text: "Reported 1.4.", threadId: bot.homeThreadId },
      ]);
    }).pipe(Effect.provide(layerBots(sql)), Effect.scoped);
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
