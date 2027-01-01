import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import {
  commitFiles,
  makeCommanderMachine,
  person,
} from "../../../../testkit/CommanderFixtures.ts";
import * as Commander from "../../../commander/Commander.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as CommanderHandlers from "./handlers.ts";
import { CommanderToolkit } from "./tools.ts";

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
const as = (access: "full-access" | "approval-required", threadId?: ThreadId) =>
  McpToolAccess.HandlersLayer.layer(CommanderHandlers.layer).pipe(
    Layer.provideMerge(
      Layer.merge(
        McpToolAccessTestkit.liveThreadsLayer,
        Layer.succeed(McpInvocationContext.McpInvocationContext, {
          environmentId: EnvironmentId.make("environment:plans"),
          requestNamespace: "client:plans",
          thread:
            threadId === undefined
              ? undefined
              : {
                  threadId,
                  providerSessionId: "provider-session:commander",
                  providerInstanceId: ProviderInstanceId.make("codex"),
                },
          client:
            threadId === undefined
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

it.live("only the registered Commander may save an inactive draft", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({
      library: { "a.txt": "1" },
      apps: { shop: { "app.test.mjs": "" } },
    });
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const commander = yield* Commander.Commander;
      const home = ThreadId.make("thread:commander");
      const other = ThreadId.make("thread:other");
      yield* sql`
        INSERT INTO orchestration_v2_projection_threads
          (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
           created_at, updated_at, payload_json)
        VALUES
          (${home}, 'library', 'Commander', 'codex', 'approval-required', 'default', '', '', '{}'),
          (${other}, 'library', 'Commander', 'codex', 'approval-required', 'default', '', '', '{}')
      `;
      const register = { action: "register-commander", threadId: home } as const;
      const client = Effect.succeed({ label: "Fox", address: null });
      const refused = yield* commander
        .access(register, { ...person, subject: "unknown-client" }, client)
        .pipe(Effect.flip);
      expect(refused.code).toBe("not-a-person");
      yield* commander.access(register, person, client);
      yield* commander.registerChat(home, person);
      expect((yield* commander.registerChat(other, person).pipe(Effect.flip)).code).toBe("invalid");
      const invoke = (input: Parameters<typeof call>[0], threadId: ThreadId) =>
        call(input, "t3_commander_plan").pipe(Effect.provide(as("approval-required", threadId)));
      const plan = machine.body as never;
      expect(yield* invoke({ action: "help" }, home)).toHaveProperty("help");
      expect(yield* invoke({ action: "draft", plan }, other)).toHaveProperty(
        "_tag",
        "OrchestratorMcpFailure",
      );
      const drafted = yield* invoke({ action: "draft", plan }, home);
      expect(drafted.plan).toMatchObject({
        state: "draft",
        approved: null,
        threadId: home,
        runs: [],
      });
      const { planId } = drafted.plan as { planId: string };
      expect(yield* invoke({ action: "show", planId }, home)).toMatchObject({ plan: { planId } });
      expect(yield* invoke({ action: "list" }, home)).toMatchObject({ plans: [{ planId }] });
      for (const action of ["change", "off", "try", "approve"]) {
        expect(yield* invoke({ action, planId }, home)).toHaveProperty("_tag", "AiError");
      }
      yield* sql`UPDATE orchestration_v2_projection_threads SET archived_at = '2027-01-01' WHERE thread_id = ${home}`;
      yield* commander.registerChat(other, person);
      expect(yield* commander.isChat(home)).toBe(false);
      expect(yield* commander.isChat(other)).toBe(true);
    }).pipe(Effect.provide(machine.server()));
  }),
);
