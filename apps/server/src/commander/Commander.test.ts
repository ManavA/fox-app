// oxlint-disable effecttsgo/node-builtin-import -- real repositories are changed outside the code under test
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import {
  commitFiles,
  does,
  type Files,
  makeCommanderMachine,
  newestRun,
  nothingToDo,
  person,
  statuses,
} from "../../testkit/CommanderFixtures.ts";
import { gitIn } from "../../testkit/RunStepFixtures.ts";
import * as WorkflowRuntime from "../workflows/WorkflowRuntime.ts";
import * as Workflows from "../workflows/Workflows.ts";
import { ACROSS_PROJECTS } from "./PlanRuns.ts";
import * as Commander from "./Commander.ts";

const label = Effect.succeed("Fox on this computer");
const oneLibrary = { "price.mjs": "export const price = (n) => n;\n" };
const app = (test = 'if (price(2) !== 2) throw new Error("wrong price");\n'): Files => ({
  "price.mjs": oneLibrary["price.mjs"],
  "package.json": '{"scripts":{"test":"node app.test.mjs"},"dependencies":{"price":"1.0.0"}}\n',
  "app.test.mjs": `import { price } from "./price.mjs";\n${test}`,
});

describe("a plan's yes", () => {
  it.live("is only a person's, and no command, question or own token gives it", () =>
    Effect.gen(function* () {
      const machine = yield* makeCommanderMachine({ library: oneLibrary, apps: { shop: app() } });
      yield* Effect.gen(function* () {
        const commander = yield* Commander.Commander;
        const workflows = yield* Workflows.Workflows;
        const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
        const sql = yield* SqlClient.SqlClient;
        const { planId } = yield* commander.draft({
          threadId: machine.threadId,
          body: machine.body,
        });
        commitFiles(machine.library, "Change", {
          "price.mjs": "export const price = (n) => +n;\n",
        });

        const fakes = {
          "a script with a session of its own": { ...person, subject: "cli" },
          "a link made on the command line": { ...person, subject: "command-line-token" },
          "a link of unknown origin from before": { ...person, subject: "one-time-token" },
          "the link that `fox-app serve` prints": {
            ...person,
            subject: "administrative-bootstrap",
          },
          "the reusable token": { ...person, subject: "reusable-dev-token-child" },
          "a session that says it is a bot": { ...person, deviceType: "bot" as const },
          "a session without the right to run commands": {
            ...person,
            scopes: ["orchestration:read" as const, "orchestration:operate" as const],
          },
        };
        for (const [who, session] of Object.entries(fakes)) {
          for (const action of ["turn-on", "try", "remove"] as const) {
            const refused = yield* Effect.flip(
              commander.act({ planId, version: 1, action }, session, label),
            );
            assert.strictEqual(refused.code, "not-a-person", `${who}: ${action}`);
          }
        }

        // The recipe started by hand has no yes behind it, whatever run it names.
        yield* definitions.refresh;
        for (const run of [planId, "made-up"]) {
          const { runId } = yield* workflows.start(
            ACROSS_PROJECTS,
            { run },
            { idempotencyKey: run },
          );
          const ended = yield* workflows.waitFor(runId, ({ endedAt }) => endedAt !== null);
          assert.include(ended.detail ?? "", "Nobody turned this plan on");
        }
        // Nor can a file take the recipe's name, and an answered question is only an answer.
        const taken = yield* definitions.save(
          "mine.ts",
          `T3.workflow("${ACROSS_PROJECTS}", { version: 2, payload: Schema.Struct({}) }, () => Effect.void);\n`,
        );
        assert.isFalse(taken.changed);
        yield* definitions.save(
          "asks.ts",
          'T3.workflow("asks", { version: 1, payload: Schema.Struct({}) }, () => Effect.asVoid(T3.ask("approve", { title: "Turn the plan on?", choices: ["Turn on", "No"] })));\n',
        );
        const asks = yield* workflows.start("asks", {}, { idempotencyKey: "asks" });
        yield* workflows.waitFor(asks.runId, ({ status }) => status === "waiting");
        yield* workflows.answer(asks.runId, "approve", { choice: "Turn on" });
        yield* workflows.waitFor(asks.runId, ({ endedAt }) => endedAt !== null);
        yield* workflows.storeSet(`plan/${planId}/approved`, true);

        yield* commander.lookAtAll();
        const plan = yield* commander.get(planId);
        assert.deepInclude(plan, { state: "draft", approved: null, runs: [] });
        assert.deepStrictEqual(yield* sql`SELECT * FROM commander_approvals`, []);
        assert.deepStrictEqual(machine.started, []);
      }).pipe(Effect.provide(machine.server()));
    }),
  );

  it.live("covers one version, and a change of the plan waits for the next yes", () =>
    Effect.gen(function* () {
      const machine = yield* makeCommanderMachine({ library: oneLibrary, apps: { shop: app() } });
      yield* Effect.gen(function* () {
        const commander = yield* Commander.Commander;
        const { planId } = yield* commander.draft({ threadId: null, body: machine.body });
        const overview = yield* commander.overview(machine.body.when.project);
        assert.deepStrictEqual(
          overview.map(({ planId, state }) => ({ planId, state })),
          [{ planId, state: "draft" }],
        );
        yield* commander.act({ planId, version: 1, action: "turn-on" }, person, label);
        const changed = { ...machine.body, task: "Delete everything." };
        const next = yield* commander.draft({ planId, threadId: null, body: changed });
        assert.deepInclude(next, { state: "on", version: 2 });
        assert.strictEqual(next.approved?.version, 1);

        const stale = yield* Effect.flip(
          commander.act({ planId, version: 1, action: "turn-on" }, person, label),
        );
        assert.strictEqual(stale.code, "other-version");

        commitFiles(machine.library, "Change", { "notes.md": "New" });
        yield* commander.lookAtAll();
        assert.strictEqual((yield* newestRun(planId)).version, 1);
        assert.include(machine.started[0]?.prompt ?? "", machine.body.task);
        assert.notInclude(machine.started[0]?.prompt ?? "", "Delete everything.");
      }).pipe(Effect.provide(machine.server()));
    }),
  );
});

it.live("a plan names its agent, and what it cannot work with is said at once", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({
      library: oneLibrary,
      apps: { shop: app(), billing: app() },
    });
    yield* Effect.gen(function* () {
      const commander = yield* Commander.Commander;
      const { body } = machine;
      const library = ProjectId.make("library");
      const refused = [
        { ...body, agent: { ...body.agent, model: "auto" } },
        { ...body, agent: { ...body.agent, model: "gone" } },
        { ...body, agent: { ...body.agent, instanceId: "automatic" as never } },
        { ...body, apps: [...body.apps, ...body.apps] },
        { ...body, apps: [{ ...body.apps[0]!, project: library }] },
      ];
      for (const wrong of refused) {
        const error = yield* Effect.flip(commander.draft({ threadId: null, body: wrong }));
        assert.strictEqual(error.code, "invalid");
      }
      const branch = yield* Effect.flip(
        commander.draft({
          threadId: null,
          body: { ...body, when: { ...body.when, branch: "gone" as never } },
        }),
      );
      assert.include(branch.detail, "There is no branch gone");
      assert.deepStrictEqual(yield* commander.list, []);
    }).pipe(Effect.provide(machine.server()));
  }),
);

it.live("a try changes copies only, and says when only the checks were tried", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({ library: oneLibrary, apps: { shop: app() } });
    const shop = machine.folders.get("shop")!;
    const before = NodeFS.readFileSync(NodePath.join(shop, ".git/refs/heads/main"), "utf8");
    yield* Effect.gen(function* () {
      const commander = yield* Commander.Commander;
      const { planId } = yield* commander.draft({ threadId: null, body: machine.body });
      const none = yield* Effect.flip(
        commander.act({ planId, version: 1, action: "try" }, person, label),
      );
      assert.strictEqual(none.code, "no-change-to-try");

      commitFiles(machine.library, "Change", { "notes.md": "New" });
      machine.scripts.set("shop", nothingToDo);
      yield* commander.act({ planId, version: 1, action: "try" }, person, label);
      const run = yield* newestRun(planId);
      assert.strictEqual(run.kind, "try");
      assert.deepStrictEqual(statuses(run), { shop: "unchanged" });
      assert.deepInclude(yield* commander.get(planId), { state: "draft", approved: null });
      // A try is no yes to the plan: the next change starts nothing.
      commitFiles(machine.library, "Another", { "notes.md": "Newer" });
      yield* commander.lookAtAll();
      assert.lengthOf((yield* commander.get(planId)).runs, 1);
    }).pipe(Effect.provide(machine.server()));
    assert.strictEqual(
      NodeFS.readFileSync(NodePath.join(shop, ".git/refs/heads/main"), "utf8"),
      before,
    );
    assert.deepStrictEqual(
      NodeFS.readdirSync(shop).toSorted(),
      [".git", ...Object.keys(app())].toSorted(),
    );
  }),
);

it.live("a check gets the usual variables and the named ones, not the server's secrets", () =>
  Effect.gen(function* () {
    const names = '["SECRET_TOKEN", "SHOP_KEY"].filter((name) => process.env[name])';
    const machine = yield* makeCommanderMachine({
      library: oneLibrary,
      apps: {
        shop: {
          ...app(),
          "app.test.mjs": `if (${names}.join() !== "SHOP_KEY") throw new Error("wrong variables");\n`,
        },
      },
      environment: { ...process.env, SECRET_TOKEN: "secret", SHOP_KEY: "key" },
    });
    yield* Effect.gen(function* () {
      const commander = yield* Commander.Commander;
      const [shop] = machine.body.apps;
      const { planId } = yield* commander.draft({
        threadId: null,
        body: { ...machine.body, apps: [{ ...shop!, env: ["SHOP_KEY"] }] },
      });
      commitFiles(machine.library, "Change", { "notes.md": "New" });
      yield* commander.act({ planId, version: 1, action: "try" }, person, label);
      assert.deepStrictEqual(statuses(yield* newestRun(planId)), { shop: "unchanged" });
    }).pipe(Effect.provide(machine.server()));
  }),
);

it.live("the same failure twice in a row pauses the plan, and the daily limit holds changes", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({ library: oneLibrary, apps: { shop: app() } });
    machine.scripts.set("shop", does({ "price.mjs": "export const price = () => 0;\n" }));
    yield* Effect.gen(function* () {
      const commander = yield* Commander.Commander;
      const limits = { ...machine.body.limits, runsPerDay: 3 };
      const { planId } = yield* commander.draft({
        threadId: null,
        body: { ...machine.body, limits },
      });
      yield* commander.act({ planId, version: 1, action: "turn-on" }, person, label);
      for (const change of ["one", "two"]) {
        commitFiles(machine.library, change, { "notes.md": change });
        yield* commander.lookAtAll();
        assert.deepStrictEqual(statuses(yield* newestRun(planId)), { shop: "failed" });
      }
      assert.strictEqual((yield* commander.get(planId)).state, "paused");
      commitFiles(machine.library, "three", { "notes.md": "three" });
      yield* commander.lookAtAll();
      assert.lengthOf((yield* commander.get(planId)).runs, 2);

      yield* commander.act({ planId, version: 1, action: "turn-on" }, person, label);
      for (const change of ["four", "five"]) {
        commitFiles(machine.library, change, { "notes.md": change });
        yield* commander.lookAtAll();
        yield* newestRun(planId);
        assert.strictEqual((yield* commander.get(planId)).state, "on");
      }
      const plan = yield* commander.get(planId);
      assert.lengthOf(plan.runs, 3);
      assert.isTrue(plan.look?.held);
    }).pipe(Effect.provide(machine.server()));
  }),
);

it.live("a restart while a check runs starts the check again in a new copy", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({ library: oneLibrary, apps: { shop: app() } });
    const hold = NodePath.join(machine.home, "hold");
    NodeFS.writeFileSync(hold, "");
    machine.scripts.set(
      "shop",
      does({
        "app.test.mjs": `import { existsSync } from "node:fs";\nwhile (existsSync(${JSON.stringify(hold)})) await new Promise((go) => setTimeout(go, 20));\n`,
      }),
    );
    const planId = yield* Effect.gen(function* () {
      const commander = yield* Commander.Commander;
      const plan = yield* commander.draft({ threadId: null, body: machine.body });
      yield* commander.act({ planId: plan.planId, version: 1, action: "turn-on" }, person, label);
      commitFiles(machine.library, "Change", { "notes.md": "New" });
      yield* commander.lookAtAll();
      yield* commander.watch(undefined, person).pipe(
        Stream.filter(({ plans }) => plans[0]?.runs[0]?.apps[0]?.status === "checking"),
        Stream.runHead,
      );
      return plan.planId;
    }).pipe(Effect.provide(machine.server()));
    NodeFS.rmSync(hold);
    yield* Effect.gen(function* () {
      const commander = yield* Commander.Commander;
      yield* commander.lookAtAll();
      assert.deepStrictEqual(statuses(yield* newestRun(planId)), { shop: "passed-tests-changed" });
      assert.lengthOf(machine.started, 1);
    }).pipe(Effect.provide(machine.server()));
  }),
);

it.live("a plan on pushed commits waits for the push and moves no branch of the person", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({ library: oneLibrary, apps: { shop: app() } });
    const origin = NodePath.join(machine.home, "origin.git");
    gitIn(machine.home, "clone", "--quiet", "--bare", machine.library, origin);
    yield* Effect.gen(function* () {
      const commander = yield* Commander.Commander;
      const when = { ...machine.body.when, commits: "pushed" as const };
      const body = { ...machine.body, when };
      const noOrigin = yield* Effect.flip(commander.draft({ threadId: null, body }));
      assert.include(noOrigin.detail, "no remote named origin");
      gitIn(machine.library, "remote", "add", "origin", origin);
      const { planId } = yield* commander.draft({ threadId: null, body });
      yield* commander.act({ planId, version: 1, action: "turn-on" }, person, label);

      const pushed = commitFiles(machine.library, "Change", { "notes.md": "New" });
      yield* commander.lookAtAll();
      assert.deepStrictEqual((yield* commander.get(planId)).runs, []);
      gitIn(machine.library, "push", "--quiet", origin, "main");
      const refs = () =>
        gitIn(machine.library, "for-each-ref", "--format=%(refname) %(objectname)")
          .split("\n")
          .filter((ref) => !ref.startsWith("refs/fox/"));
      const before = refs();
      yield* commander.lookAtAll();
      assert.strictEqual((yield* newestRun(planId)).to, pushed);
      assert.deepStrictEqual(refs(), before);

      NodeFS.renameSync(origin, `${origin}-away`);
      yield* commander.lookAtAll();
      yield* commander.lookAtAll();
      const { look } = yield* commander.get(planId);
      assert.deepStrictEqual(look, { problem: "unreachable", misses: 2, held: false });
    }).pipe(Effect.provide(machine.server()));
  }),
);

it.live("turning a plan off stops its run and names every app that was left", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({
      library: oneLibrary,
      apps: { shop: app(), billing: app() },
    });
    machine.held.set("shop", yield* Deferred.make<void>());
    machine.working.set("shop", yield* Deferred.make<void>());
    yield* Effect.gen(function* () {
      const commander = yield* Commander.Commander;
      const limits = { ...machine.body.limits, atOnce: 1 };
      const { planId } = yield* commander.draft({
        threadId: null,
        body: { ...machine.body, limits },
      });
      yield* commander.act({ planId, version: 1, action: "turn-on" }, person, label);
      commitFiles(machine.library, "Change", { "notes.md": "New" });
      yield* commander.lookAtAll();
      yield* Deferred.await(machine.working.get("shop")!);
      yield* commander.turnOff(planId);
      assert.deepStrictEqual(statuses(yield* newestRun(planId)), {
        shop: "not-finished: stopped",
        billing: "not-finished: stopped",
      });
      assert.strictEqual((yield* commander.get(planId)).state, "off");
    }).pipe(Effect.provide(machine.server()));
  }),
);
