import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { commitFiles, makeCommanderMachine } from "../../../../testkit/CommanderFixtures.ts";
import { BotChats } from "../../../bots/BotChats.ts";
import * as Commander from "../../../commander/Commander.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as CommanderHandlers from "./handlers.ts";
import { CommanderToolkit } from "./tools.ts";

const threadCaller = {
  threadId: ThreadId.make("thread:commander"),
  providerSessionId: "provider-session:commander",
  providerInstanceId: ProviderInstanceId.make("codex"),
};
const call = (
  input: { readonly [key: string]: Schema.Json },
  name: "t3_plan" | "t3_commander_plan" = "t3_plan",
) =>
  Effect.gen(function* () {
    const toolkit = yield* CommanderToolkit;
    return yield* toolkit.handle(name, input as never).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((parts) => parts.at(-1)?.result as Record<string, unknown>),
    );
  });
const as = (access: "full-access" | "approval-required", commander?: boolean) =>
  McpToolAccess.HandlersLayer.layer(CommanderHandlers.layer).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        McpToolAccessTestkit.liveThreadsLayer,
        Layer.succeed(BotChats, {
          of: () =>
            Effect.succeed(
              commander === true
                ? {
                    botId: "commander",
                    kind: "commander",
                    name: "Commander",
                    role: "",
                    notes: "",
                    mode: "approval-required",
                    taskId: null,
                    own: true,
                  }
                : null,
            ),
        }),
        Layer.succeed(McpInvocationContext.McpInvocationContext, {
          environmentId: EnvironmentId.make("environment:plans"),
          requestNamespace: "client:plans",
          thread: commander === undefined ? undefined : threadCaller,
          client:
            commander === undefined
              ? { sessionId: "session-1", label: "fox-app CLI", access }
              : undefined,
          capabilities: new Set(["orchestration"] as const),
          issuedAt: 0,
        }),
      ),
    ),
  );

it.live("an agent drafts, changes and stops a plan, and has no way to try it or turn it on", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({
      library: { "a.txt": "1" },
      apps: { shop: { "app.test.mjs": "" } },
    });
    const { body, folders } = machine;
    const plan = {
      ...body,
      when: { ...body.when, project: folders.get("library")! },
      apps: [{ ...body.apps[0]!, project: folders.get("shop")! }],
      agent: { ...body.agent },
    };
    yield* Effect.gen(function* () {
      const commander = yield* Commander.Commander;
      const full = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        Effect.provide(effect, as("full-access"));
      const drafted = yield* full(call({ action: "draft", plan: plan as never }));
      expect(drafted).toMatchObject({ plan: { state: "draft", body } });
      const { planId } = drafted["plan"] as { planId: string };
      yield* full(call({ action: "change", planId, plan: { ...plan, title: "Other" } as never }));

      for (const action of ["turn-on", "try", "approve"]) {
        const answer = yield* full(call({ action, planId }));
        expect(answer["_tag"]).toBe("AiError");
      }
      const limited = yield* Effect.provide(
        call({ action: "draft", plan: plan as never }),
        as("approval-required"),
      );
      expect(limited["_tag"]).toBe("OrchestratorMcpFailure");

      commitFiles(machine.library, "Change", { "a.txt": "2" });
      yield* commander.lookAtAll();
      const { plans } = yield* full(call({ action: "list" }));
      expect(plans).toMatchObject([
        { planId, state: "draft", version: 2, approved: null, runs: [] },
      ]);
    }).pipe(Effect.provide(machine.server()));
  }),
);

it.live("a supervised Commander can draft only an inactive plan in its own chat", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({
      library: { "a.txt": "1" },
      apps: { shop: { "app.test.mjs": "" } },
    });
    const plan = machine.body as never;
    yield* Effect.gen(function* () {
      const invoke = (input: Parameters<typeof call>[0], own: boolean) =>
        call(input, "t3_commander_plan").pipe(Effect.provide(as("approval-required", own)));
      expect(yield* invoke({ action: "help" }, true)).toHaveProperty("help");
      expect(yield* invoke({ action: "draft", plan }, false)).toHaveProperty(
        "_tag",
        "OrchestratorMcpFailure",
      );
      const drafted = yield* invoke({ action: "draft", plan }, true);
      expect(drafted.plan).toMatchObject({
        state: "draft",
        approved: null,
        threadId: threadCaller.threadId,
        runs: [],
      });
      const { planId } = drafted.plan as { planId: string };
      expect(yield* invoke({ action: "show", planId }, true)).toMatchObject({ plan: { planId } });
      expect(yield* invoke({ action: "list" }, true)).toMatchObject({ plans: [{ planId }] });
      for (const action of ["change", "off", "try", "approve"]) {
        expect(yield* invoke({ action, planId }, true)).toHaveProperty("_tag", "AiError");
      }
    }).pipe(Effect.provide(machine.server()));
  }),
);
