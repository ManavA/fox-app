import { assert, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { WorkflowPlan } from "@t3tools/contracts/commander";
import type { OrchestrationV2ServerCommand } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import {
  makeCommanderMachine,
  newestRun,
  nothingToDo,
  person,
} from "../../testkit/CommanderFixtures.ts";
import { Commander } from "./Commander.ts";
import * as PlanReports from "./PlanReports.ts";

type Message = Extract<OrchestrationV2ServerCommand, { type: "message.dispatch" }>;

const NOW = "2026-12-30T00:00:00.000Z";
const label = Effect.succeed("Fox on this computer");
const work = (title: string, names: ReadonlyArray<string>, app = "shop"): WorkflowPlan => ({
  kind: "workflow",
  title,
  order: "parallel",
  steps: names.map((name) => ({
    id: name.toLowerCase(),
    name,
    project: ProjectId.make(app),
    branch: "main" as never,
    task: `Review as ${name}.`,
    agent: { instanceId: ProviderInstanceId.make("codex"), model: "codex-test" },
    mode: "approval-required",
    checks: ["true"],
  })),
  limits: { atOnce: 2, minutes: 5, runsPerDay: 9 },
});

const setup = Effect.fnUntraced(function* () {
  const machine = yield* makeCommanderMachine({
    library: { README: "" },
    apps: { shop: { README: "" }, bakery: { README: "" } },
  });
  const sent: Array<Message> = [];
  const reports = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return yield* PlanReports.make((message) =>
      Effect.sync(() => sent.push(message)).pipe(
        Effect.andThen(say(message.threadId, message.messageId, "user", message.text)),
        Effect.provideService(SqlClient.SqlClient, sql),
      ),
    );
  });
  return { machine, sent, reports };
});

const say = Effect.fnUntraced(function* (
  thread: string,
  id: string,
  role: "user" | "assistant",
  text: string,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO orchestration_v2_projection_messages
      (message_id, thread_id, role, streaming, created_at, updated_at, payload_json)
    VALUES (${id}, ${thread}, ${role}, 0, ${NOW}, ${NOW}, ${JSON.stringify({ text })})
  `;
});

const openChat = Effect.fnUntraced(function* (threadId: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO orchestration_v2_projection_threads
      (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json)
    VALUES (${threadId}, 'shop', 'Commander', 'codex', 'auto', 'default', ${NOW}, ${NOW}, '{}')
  `;
  yield* sql`INSERT INTO commander_chat (singleton, thread_id) VALUES (1, ${threadId})`;
});

it.live("Commander answers once when all agents of a request have ended", () =>
  Effect.gen(function* () {
    const { machine, sent, reports: makeReports } = yield* setup();
    const { threadId } = machine;
    machine.held.set("bakery", yield* Deferred.make<void>());
    yield* Effect.gen(function* () {
      const reports = yield* makeReports;
      const commander = yield* Commander;
      yield* openChat(threadId);
      const first = yield* commander.draft({ threadId, body: work("Review", ["Ada", "Bob"]) });
      const second = yield* commander.draft({ threadId, body: work("Look", ["Cleo"], "bakery") });
      for (const plan of [first, second]) {
        const at = { planId: plan.planId, version: plan.version };
        yield* commander.act({ ...at, action: "turn-on" }, person, label);
        yield* commander.act({ ...at, action: "start" }, person, label);
      }
      const run = yield* newestRun(first.planId);
      yield* say(run.apps[0]!.threadId!, "answer-ada", "assistant", "The beds are too narrow.");
      yield* reports.look();
      assert.deepEqual(sent, [], "other work for the request is still going");

      yield* Deferred.succeed(machine.held.get("bakery")!, undefined);
      yield* newestRun(second.planId);
      yield* reports.look();
      yield* reports.look();
      assert.lengthOf(sent, 1);
      const [message] = sent;
      assert.equal(message!.threadId, threadId);
      assert.equal(message!.createdBy, "agent");
      assert.equal(message!.dispatchMode.type, "queue_after_active");
      const { notification } = message!;
      assert.equal(notification?.outcome, "completed");
      assert.equal(notification?.summary, "All agents have finished");
      assert.deepEqual(
        notification?.threads?.map(({ title }) => title),
        ["Ada", "Bob", "Cleo"],
      );
      assert.include(notification?.detail, "Ada\n\nThe beds are too narrow.");
      assert.notInclude(notification?.detail, "Now answer");
      for (const words of ["Ada", "Bob", "Cleo", "The beds are too narrow.", "Start no new work"]) {
        assert.include(message!.text, words);
      }
      // A restart reads the same database again.
      yield* (yield* makeReports).look();
      assert.lengthOf(sent, 1);
    }).pipe(Effect.provide(machine.server()));
  }),
);

it.live("Commander says what failed and nothing about work that the person stopped", () =>
  Effect.gen(function* () {
    const { machine, sent, reports: makeReports } = yield* setup();
    const { threadId } = machine;
    machine.scripts.set("shop", (input) => ({ ...nothingToDo(input), ending: "failed" }));
    machine.held.set("bakery", yield* Deferred.make<void>());
    machine.working.set("bakery", yield* Deferred.make<void>());
    yield* Effect.gen(function* () {
      const reports = yield* makeReports;
      const commander = yield* Commander;
      yield* openChat(threadId);
      const start = Effect.fnUntraced(function* (body: WorkflowPlan, chat = true) {
        const plan = yield* commander.draft({ threadId: chat ? threadId : null, body });
        const at = { planId: plan.planId, version: plan.version };
        yield* commander.act({ ...at, action: "turn-on" }, person, label);
        yield* commander.act({ ...at, action: "start" }, person, label);
        return at;
      });
      const stopped = yield* start(work("Look", ["Cleo"], "bakery"));
      yield* Deferred.await(machine.working.get("bakery")!);
      yield* commander.act({ ...stopped, action: "turn-off" }, person, label);
      yield* newestRun(stopped.planId);
      yield* reports.look();
      assert.deepEqual(sent, []);

      yield* newestRun((yield* start(work("Elsewhere", ["Dan"]), false)).planId);
      yield* reports.look();
      assert.deepEqual(sent, [], "a plan without a chat has nobody to answer");

      yield* newestRun((yield* start(work("Review", ["Ada"]))).planId);
      yield* reports.look();
      assert.lengthOf(sent, 1);
      assert.equal(sent[0]!.notification?.outcome, "failed");
      assert.equal(sent[0]!.notification?.summary, "The agent could not finish");
      assert.include(sent[0]!.text, "not done");
    }).pipe(Effect.provide(machine.server()));
  }),
);

it.live("a repeated plan speaks up only for something new", () =>
  Effect.gen(function* () {
    const { machine, sent, reports: makeReports } = yield* setup();
    const { threadId } = machine;
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const reports = yield* makeReports;
      const commander = yield* Commander;
      yield* openChat(threadId);
      const body = work("Each hour", ["Ada"]);
      const plan = yield* commander.draft({ threadId, body });
      const at = { planId: plan.planId, version: plan.version };
      yield* commander.act({ ...at, action: "turn-on" }, person, label);
      const run = Effect.gen(function* () {
        yield* commander.act({ ...at, action: "start" }, person, label);
        yield* newestRun(plan.planId);
        // Only the trigger of the saved plan matters here; its clock has its own tests.
        yield* sql`
          UPDATE commander_plan_versions SET body_json = json_set(body_json, '$.trigger',
            json('{"kind":"interval","minutes":60}'))
        `;
        yield* reports.look();
        yield* sql`UPDATE commander_plan_versions SET body_json = json_remove(body_json, '$.trigger')`;
      });
      yield* run;
      assert.deepEqual(sent, [], "nothing changed");
      machine.scripts.set("shop", (input) => ({ ...nothingToDo(input), ending: "failed" }));
      yield* run;
      assert.lengthOf(sent, 1, "the first failure is news");
      yield* run;
      assert.lengthOf(sent, 1, "the same failure again is not");
    }).pipe(Effect.provide(machine.server()));
  }),
);
