import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import {
  commitFiles,
  makeCommanderMachine,
  newestRun,
  nothingToDo,
  person,
} from "../../../../testkit/CommanderFixtures.ts";
import { BotChats } from "../../../bots/BotChats.ts";
import * as Commander from "../../../commander/Commander.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../../../serverSettings.ts";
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
interface Asked {
  readonly mode?: RuntimeMode;
  readonly ceiling?: RuntimeMode;
  readonly by?: "user" | "agent";
  readonly scheduled?: boolean;
  readonly startedByUser?: true;
  readonly chatMode?: RuntimeMode;
}
const layerThreads = ({ by = "user", scheduled = false, chatMode = "full-access" }: Asked) =>
  Layer.effect(
    ThreadManagement.ThreadManagementService,
    Effect.map(ThreadManagement.ThreadManagementService, (real) =>
      ThreadManagement.ThreadManagementService.of({
        ...real,
        getThreadShell: (threadId) =>
          Effect.succeed({
            ...McpToolAccessTestkit.liveThreadShell(threadId),
            modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "codex-test" },
            runtimeMode: chatMode,
          }),
        getThreadRecords: () =>
          Effect.succeed({
            runs: [{ id: "run:mcp-test", userMessageId: "message:asked" }],
          } as never),
        getMessagesById: () =>
          Effect.succeed(
            new Map([
              ["message:asked", { createdBy: by, ...(scheduled ? { scheduledTaskId: "t" } : {}) }],
            ]) as never,
          ),
      }),
    ),
  ).pipe(Layer.provide(McpToolAccessTestkit.liveThreadsLayer));
const as = (access: "full-access" | "approval-required", threadId?: ThreadId, asked: Asked = {}) =>
  McpToolAccess.HandlersLayer.layer(CommanderHandlers.layer).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        layerThreads(asked),
        Layer.succeed(BotChats, { of: () => Effect.succeed(null) }),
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
              ? {
                  sessionId: "session-1",
                  label: "fox-app CLI",
                  access,
                  startedByUser: asked.startedByUser,
                }
              : undefined,
          ...(asked.mode === undefined ? {} : { commanderWindowRuntimeMode: asked.mode }),
          ...(asked.ceiling === undefined ? {} : { runtimeModeCeiling: asked.ceiling }),
          capabilities: new Set(["orchestration"] as const),
          issuedAt: 0,
        }),
      ),
    ),
  );

it.live("an agent drafts, changes and stops a plan", () =>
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

it.live("only the registered Commander may use the plan tool, and a draft stays still", () =>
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
      const plan = {
        title: "Follow the library",
        steps: [{ name: "Shop", project: "shop", task: "Follow the library." }],
      };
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
      expect(yield* invoke({ action: "facts" }, home)).toMatchObject({
        facts: {
          projects: expect.arrayContaining([expect.objectContaining({ id: "shop" })]),
          agents: [
            expect.objectContaining({
              instanceId: "codex",
              models: [
                expect.objectContaining({ slug: "codex-test" }),
                expect.objectContaining({ slug: "review-test" }),
              ],
            }),
          ],
        },
      });
      expect(yield* invoke({ action: "branches", project: "shop" }, home)).toMatchObject({
        branches: [{ name: "main", commits: "local" }],
      });
      expect(yield* invoke({ action: "change", planId, plan }, home)).toMatchObject({
        plan: { planId, version: 2, state: "draft", runs: [] },
      });
      for (const action of ["off", "try", "approve", "turn-on"]) {
        expect(yield* invoke({ action, planId }, home)).toHaveProperty("_tag", "AiError");
      }
      yield* sql`UPDATE orchestration_v2_projection_threads SET archived_at = '2027-01-01' WHERE thread_id = ${home}`;
      yield* commander.registerChat(other, person);
      expect(yield* commander.isChat(home)).toBe(false);
      expect(yield* commander.isChat(other)).toBe(true);
    }).pipe(Effect.provide(machine.server()));
  }),
);
const home = ThreadId.make("thread:commander");
const withCommander = Effect.fn("withCommander")(function* <A, E, R>(
  effect: Effect.Effect<A, E, R>,
) {
  const sql = yield* SqlClient.SqlClient;
  const commander = yield* Commander.Commander;
  yield* sql`
    INSERT INTO orchestration_v2_projection_threads
      (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
       created_at, updated_at, payload_json)
    VALUES (${home}, 'library', 'Commander', 'codex', 'full-access', 'default', '', '', '{}')
  `;
  yield* commander.registerChat(home, person);
  return yield* effect;
});
const tell = (input: Parameters<typeof call>[0], asked: Asked = { mode: "full-access" }) =>
  call(input, "t3_commander_plan").pipe(Effect.provide(as("full-access", home, asked)));
const twoSteps = {
  title: "Write and check prices",
  steps: [
    { name: "Write", project: "Shop", task: "Write PRICES.md." },
    {
      name: "Check",
      project: "Shop",
      task: "Check PRICES.md.",
      agent: { instanceId: "codex", model: "Reviewer" },
    },
  ],
};
const shopMachine = makeCommanderMachine({
  library: { README: "" },
  apps: { shop: { README: "" } },
});

it.live("a request in a Full access chat starts at once, with names and with Workflows off", () =>
  Effect.gen(function* () {
    const machine = yield* shopMachine;
    yield* withCommander(
      Effect.gen(function* () {
        const answer = yield* tell({ action: "start", plan: twoSteps });
        expect(answer).toMatchObject({
          next: expect.stringContaining("Started."),
          plan: {
            state: "on",
            approved: { by: "Commander" },
            body: {
              steps: [
                {
                  id: "write",
                  project: "shop",
                  branch: "main",
                  mode: "full-access",
                  agent: { model: "codex-test" },
                },
                { id: "check", agent: { model: "review-test" } },
              ],
            },
          },
        });
        const { planId } = answer["plan"] as { planId: string };
        expect((yield* newestRun(planId)).apps.map(({ status }) => status)).toEqual([
          "unchanged",
          "unchanged",
        ]);
        const settings = yield* ServerSettings.ServerSettingsService;
        expect((yield* settings.getSettings).workflowsEnabled).toBe(true);
        const again = yield* tell({ action: "start", planId });
        expect(again).toMatchObject({ plan: { runs: [{ state: "queued" }, { state: "ended" }] } });
        yield* newestRun(planId);
      }),
    ).pipe(Effect.provide(machine.server(false)));
  }),
);

it.live("a narrower chat asks one time and gives its steps no wider mode", () =>
  Effect.gen(function* () {
    const machine = yield* shopMachine;
    yield* withCommander(
      Effect.gen(function* () {
        const commander = yield* Commander.Commander;
        const wide = {
          ...twoSteps,
          steps: twoSteps.steps.map((step) => ({ ...step, mode: "full-access" })),
        };
        const answer = yield* tell({ action: "start", plan: wide }, { mode: "approval-required" });
        expect(answer).toMatchObject({
          next: expect.stringContaining("Not started yet"),
          plan: {
            state: "draft",
            asks: true,
            runs: [],
            body: { steps: [{ mode: "approval-required" }, { mode: "approval-required" }] },
          },
        });
        const { planId, version } = answer["plan"] as { planId: string; version: number };
        const limited = yield* tell(
          { action: "start", plan: wide },
          { mode: "full-access", ceiling: "auto-accept-edits" },
        );
        expect(limited).toMatchObject({
          plan: { asks: true, body: { steps: [{ mode: "auto-accept-edits" }, {}] } },
        });
        yield* commander.act({ planId, version, action: "start" }, person, Effect.succeed("Fox"));
        expect((yield* newestRun(planId)).state).toBe("ended");
        expect((yield* commander.get(planId)).asks).toBeUndefined();
        expect(machine.started.map(({ mode }) => mode)).toEqual([
          "approval-required",
          "approval-required",
        ]);
      }),
    ).pipe(Effect.provide(machine.server()));
  }),
);

it.live("a message that no person wrote starts nothing", () =>
  Effect.gen(function* () {
    const machine = yield* shopMachine;
    yield* withCommander(
      Effect.forEach([{ by: "agent" }, { scheduled: true }] as const, (asked) =>
        Effect.gen(function* () {
          const answer = yield* tell(
            { action: "start", plan: twoSteps },
            { mode: "full-access", ...asked },
          );
          expect(answer).toMatchObject({ plan: { state: "draft", asks: true, runs: [] } });
        }),
      ),
    ).pipe(Effect.provide(machine.server()));
    expect(machine.started).toEqual([]);
  }),
);

it.live("names the chat of a step while its agent works", () =>
  Effect.gen(function* () {
    const machine = yield* shopMachine;
    const gate = yield* Deferred.make<void>();
    const working = yield* Deferred.make<void>();
    machine.held.set("shop", gate);
    machine.working.set("shop", working);
    machine.scripts.set("shop", nothingToDo);
    yield* withCommander(
      Effect.gen(function* () {
        const commander = yield* Commander.Commander;
        const answer = yield* tell({ action: "start", plan: twoSteps });
        const { planId } = answer["plan"] as { planId: string };
        yield* Deferred.await(working);
        const [step, next] = (yield* commander.get(planId)).runs[0]!.apps;
        expect(step).toMatchObject({
          status: "working",
          threadId: expect.stringMatching(/^workflow:/u),
        });
        expect(next).toMatchObject({ status: "waiting", threadId: null });
        expect(yield* tell({ action: "stop", planId })).toMatchObject({
          plan: { state: "off", runs: [{ state: "ended" }] },
        });
        yield* Deferred.succeed(gate, undefined);
      }),
    ).pipe(Effect.provide(machine.server()));
  }),
);

it.live("says which names exist when one is wrong", () =>
  Effect.gen(function* () {
    const machine = yield* shopMachine;
    yield* withCommander(
      Effect.gen(function* () {
        const wrong = yield* tell({
          action: "start",
          plan: { title: "x", steps: [{ name: "Write", project: "store", task: "Write." }] },
        });
        expect(wrong).toMatchObject({ message: expect.stringContaining("library, shop") });
        const none = yield* tell({
          action: "start",
          plan: { title: "x", steps: [{ name: "Write", task: "Write." }] },
        });
        expect(none).toMatchObject({ message: expect.stringContaining("Say which project") });
        expect(yield* tell({ action: "facts" })).toMatchObject({
          facts: {
            projects: expect.arrayContaining([expect.objectContaining({ branch: "main" })]),
          },
        });
      }),
    ).pipe(Effect.provide(machine.server()));
  }),
);

it.live("an agent of a Full access chat starts a plan at once when the person asks for it", () =>
  Effect.gen(function* () {
    const machine = yield* shopMachine;
    yield* withCommander(
      Effect.gen(function* () {
        const drafted = yield* tell({ action: "draft", plan: twoSteps });
        const { planId, body } = drafted["plan"] as { planId: string; body: Schema.Json };
        const ask = (input: Parameters<typeof call>[0], asked: Asked = {}, threadId?: ThreadId) =>
          call(input).pipe(Effect.provide(as("full-access", threadId, asked)));

        expect(yield* ask({ action: "start", planId }, { by: "agent" }, home)).toMatchObject({
          plan: { asks: true, runs: [] },
        });
        expect(yield* ask({ action: "start", planId }, {}, home)).toMatchObject({
          plan: { state: "on" },
        });
        yield* newestRun(planId);

        const fresh = yield* ask({ action: "start", plan: body, threadId: home }, {}, home);
        expect(fresh).toMatchObject({ plan: { state: "on", threadId: home } });
        yield* newestRun((fresh["plan"] as { planId: string }).planId);
        const fromTerminal = yield* ask({ action: "start", plan: body });
        expect(fromTerminal).toMatchObject({ plan: { state: "on", threadId: null } });
        yield* newestRun((fromTerminal["plan"] as { planId: string }).planId);

        const inChat = { action: "start", plan: body, threadId: home };
        expect(yield* ask(inChat, { by: "agent" })).toMatchObject({
          plan: { asks: true, runs: [], threadId: home },
        });
        expect(yield* ask(inChat, { chatMode: "approval-required" })).toMatchObject({
          plan: {
            asks: true,
            runs: [],
            body: { steps: [{ mode: "approval-required" }, { mode: "approval-required" }] },
          },
        });
        const typed = yield* ask(inChat, { by: "agent", startedByUser: true });
        expect(typed).toMatchObject({ plan: { state: "on", threadId: home } });
        yield* newestRun((typed["plan"] as { planId: string }).planId);
      }),
    ).pipe(Effect.provide(machine.server(false)));
  }),
);
