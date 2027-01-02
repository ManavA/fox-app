// oxlint-disable effecttsgo/node-builtin-import -- the scripted agent reads its real worktree
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { assert, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as DateTime from "effect/DateTime";
import * as TestClock from "effect/testing/TestClock";
import {
  commitFiles,
  does,
  makeCommanderMachine,
  newestRun,
  nothingToDo,
  person,
} from "../../testkit/CommanderFixtures.ts";
import { gitIn } from "../../testkit/RunStepFixtures.ts";
import { Commander } from "./Commander.ts";
import { PlanStore } from "./PlanStore.ts";

it.live("starts an approved manual plan and gives the reviewer the verified writer commit", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({
      library: { README: "" },
      apps: { shop: { README: "" } },
    });
    const prices = "# Prices\n\n- Coffee: $4\n";
    machine.scripts.set("shop", (input) => {
      if (input.prompt.includes("Write PRICES.md")) {
        return does({ "PRICES.md": prices })(input);
      }
      assert.equal(NodeFS.readFileSync(NodePath.join(input.copy, "PRICES.md"), "utf8"), prices);
      return nothingToDo(input);
    });
    yield* Effect.gen(function* () {
      const commander = yield* Commander;
      const agent = { instanceId: ProviderInstanceId.make("codex"), model: "codex-test" };
      const common = {
        project: ProjectId.make("shop"),
        branch: "main" as never,
        agent,
        mode: "approval-required",
        checks: ["test -s PRICES.md"],
      } as const;
      const draft = yield* commander.draft({
        threadId: machine.threadId,
        body: {
          kind: "workflow",
          title: "Write and review prices",
          order: "sequential",
          steps: [
            {
              ...common,
              id: "write",
              name: "Writer",
              task: "Write PRICES.md.",
              mode: "auto-accept-edits",
            },
            {
              ...common,
              id: "review",
              name: "Reviewer",
              task: "Review PRICES.md.",
              agent: { ...agent, model: "review-test" },
            },
          ],
          limits: { atOnce: 2, minutes: 5, runsPerDay: 2 },
        },
      });
      const at = { planId: draft.planId, version: draft.version };
      const label = Effect.succeed("Fox on this computer");
      yield* commander.lookAtAll();
      assert.deepEqual((yield* commander.get(draft.planId)).runs, []);
      const approved = yield* commander.act({ ...at, action: "turn-on" }, person, label);
      assert.deepEqual(approved?.runs, []);
      const untrusted = yield* Effect.flip(
        commander.act({ ...at, action: "start" }, { ...person, subject: "unknown-client" }, label),
      );
      assert.equal(untrusted.code, "not-a-person");
      yield* commander.act({ ...at, action: "start" }, person, label);
      const run = yield* newestRun(draft.planId);
      const [writer, reviewer] = run.apps;
      assert.deepEqual(
        run.apps.map(({ name, status }) => [name, status]),
        [
          ["Writer", "passed"],
          ["Reviewer", "unchanged"],
        ],
        JSON.stringify(run.apps),
      );
      assert.isNotNull(writer?.commit);
      assert.deepEqual(
        writer?.after.map(({ status }) => status),
        ["passed"],
      );
      assert.deepEqual(
        reviewer?.before.map(({ status }) => status),
        ["passed"],
      );
      assert.equal(reviewer?.base, writer?.commit);
      assert.notEqual(reviewer?.threadId, writer?.threadId);
      assert.deepEqual(
        machine.started.map(({ model, mode }) => [model, mode]),
        [
          ["codex-test", "auto-accept-edits"],
          ["review-test", "approval-required"],
        ],
      );
    }).pipe(Effect.provide(machine.server()));
  }),
);

it.effect("a scheduled plan runs once when its time arrives", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({
      library: { README: "" },
      apps: { shop: { README: "" } },
    });
    yield* Effect.gen(function* () {
      const commander = yield* Commander;
      const at = DateTime.formatIso(DateTime.addDuration(yield* DateTime.now, "10 minutes"));
      const scheduled = yield* commander.draft({
        threadId: machine.threadId,
        body: {
          kind: "workflow",
          title: "Review prices later",
          trigger: { kind: "at", at },
          order: "sequential",
          steps: [
            {
              id: "review",
              project: ProjectId.make("shop"),
              name: "Review",
              branch: "main" as never,
              task: "Review prices.",
              agent: { instanceId: ProviderInstanceId.make("codex"), model: "review-test" },
              mode: "approval-required",
              checks: [],
            },
          ],
          limits: { atOnce: 1, minutes: 5, runsPerDay: 4 },
        },
      });
      yield* commander.act(
        { planId: scheduled.planId, version: scheduled.version, action: "turn-on" },
        person,
        Effect.succeed("Fox on this computer"),
      );
      yield* commander.lookAtAll();
      assert.deepEqual((yield* commander.get(scheduled.planId)).runs, []);
      yield* TestClock.adjust("10 minutes");
      yield* commander.lookAtAll();
      const run = yield* TestClock.withLive(newestRun(scheduled.planId));
      assert.equal(run.apps[0]?.status, "unchanged", JSON.stringify(run.apps));
      yield* TestClock.adjust("1 day");
      yield* commander.lookAtAll();
      assert.lengthOf((yield* commander.get(scheduled.planId)).runs, 1);
    }).pipe(Effect.provide(machine.server()));
  }),
);

it.effect("a daily plan runs once a day at its time", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({
      library: { README: "" },
      apps: { shop: { README: "" } },
    });
    yield* Effect.gen(function* () {
      const commander = yield* Commander;
      const body = yield* commander.complete(
        {
          title: "Morning check",
          trigger: { kind: "daily", time: "01:00", timeZone: "UTC" },
          steps: [{ name: "Look", project: "shop", task: "Look at the prices." }],
        },
        { agent: undefined, mode: "approval-required" },
      );
      const plan = yield* commander.draft({ threadId: machine.threadId, body });
      yield* commander.startFromChat(plan.planId, {
        threadId: machine.threadId,
        asksFirst: false,
        label: "Commander",
      });
      const runs = Effect.map(commander.get(plan.planId), (found) => found.runs.length);
      for (const [minutes, count] of [
        [30, 0],
        [31, 1],
        [60 * 20, 1],
        [60 * 4, 2],
      ] as const) {
        yield* TestClock.adjust(`${minutes} minutes`);
        yield* commander.lookAtAll();
        assert.equal(yield* runs, count);
        if (count > 0) yield* TestClock.withLive(newestRun(plan.planId));
      }
    }).pipe(Effect.provide(machine.server()));
  }),
);

it.live("pins the remote-only origin baseline when the person turns the plan on", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({
      library: { README: "" },
      apps: { shop: { README: "" } },
    });
    const origin = NodePath.join(machine.home, "origin");
    gitIn(machine.home, "clone", "--quiet", machine.library, origin);
    gitIn(machine.library, "remote", "add", "origin", origin);
    const baseline = commitFiles(origin, "Baseline on origin", { "price.txt": "3" });

    yield* Effect.gen(function* () {
      const commander = yield* Commander;
      const draft = yield* commander.draft({
        threadId: machine.threadId,
        body: {
          kind: "workflow",
          title: "Watch prices",
          trigger: {
            kind: "change",
            project: ProjectId.make("library"),
            branch: "main",
            commits: "pushed",
          },
          order: "sequential",
          steps: [
            {
              id: "review",
              project: ProjectId.make("shop"),
              name: "Review",
              branch: "main",
              task: "Review prices.",
              agent: { instanceId: ProviderInstanceId.make("codex"), model: "review-test" },
              mode: "approval-required",
              checks: [],
            },
          ],
          limits: { atOnce: 1, minutes: 5, runsPerDay: 4 },
        },
      });
      yield* commander.act(
        { planId: draft.planId, version: draft.version, action: "turn-on" },
        person,
        Effect.succeed("Fox on this computer"),
      );

      assert.equal(
        gitIn(machine.library, "show-ref", "--hash", `refs/fox/plans/${draft.planId}`).trim(),
        baseline,
      );
      const changed = commitFiles(origin, "Update origin", { "price.txt": "4" });
      yield* commander.lookAtAll();
      assert.lengthOf((yield* commander.get(draft.planId)).runs, 1);
      const run = yield* newestRun(draft.planId);
      assert.equal(run.from, baseline);
      assert.equal(run.to, changed);
      assert.equal(run.apps[0]?.status, "unchanged");
    }).pipe(Effect.provide(machine.server()));
  }),
);

it.live("turning off rolls back if the run cannot be stopped durably", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({
      library: { README: "" },
      apps: { shop: { README: "" } },
      checks: ["test -f README"],
    });
    const working = yield* Deferred.make<void>();
    machine.working.set("shop", working);
    machine.held.set("shop", yield* Deferred.make<void>());

    yield* Effect.gen(function* () {
      const commander = yield* Commander;
      const sql = yield* SqlClient.SqlClient;
      const plan = yield* commander.draft({ threadId: machine.threadId, body: machine.body });
      yield* commander.act(
        { planId: plan.planId, version: plan.version, action: "turn-on" },
        person,
        Effect.succeed("Fox on this computer"),
      );
      commitFiles(machine.library, "Publish price information", { "price.txt": "4" });
      yield* commander.lookAtAll();
      yield* Deferred.await(working);

      yield* sql`
        CREATE TRIGGER reject_plan_stop BEFORE UPDATE OF state ON commander_runs
        WHEN NEW.state = 'ended'
        BEGIN SELECT RAISE(ABORT, 'injected stop failure'); END
      `;
      const stop = yield* Effect.exit(commander.turnOff(plan.planId));
      yield* sql`DROP TRIGGER reject_plan_stop`;
      assert.isTrue(Exit.isFailure(stop));
      const unchanged = yield* commander.get(plan.planId);
      assert.equal(unchanged.state, "on");
      assert.equal(unchanged.runs[0]?.state, "running");

      const stopped = yield* commander.turnOff(plan.planId);
      assert.equal(stopped.state, "off");
      assert.equal(stopped.runs[0]?.state, "ended");
    }).pipe(Effect.provide(machine.server()));
  }),
);

it.live("runs two parallel steps in the same project from independent copies", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({
      library: { README: "" },
      apps: { shop: { README: "" } },
    });
    const gate = yield* Deferred.make<void>();
    machine.held.set("shop", gate);
    machine.scripts.set("shop", (input) =>
      does(input.prompt.includes("Write one") ? { "one.txt": "1" } : { "two.txt": "2" })(input),
    );
    yield* Effect.gen(function* () {
      const commander = yield* Commander;
      const common = {
        project: ProjectId.make("shop"),
        branch: "main",
        agent: { instanceId: ProviderInstanceId.make("codex"), model: "codex-test" },
        mode: "approval-required",
        checks: [],
      } as const;
      const draft = yield* commander.draft({
        threadId: machine.threadId,
        body: {
          kind: "workflow",
          title: "Write files in parallel",
          order: "parallel",
          steps: [
            { ...common, id: "one", name: "One", task: "Write one file." },
            { ...common, id: "two", name: "Two", task: "Write the second file." },
          ],
          limits: { atOnce: 2, minutes: 5, runsPerDay: 1 },
        },
      });
      yield* commander.act(
        { planId: draft.planId, version: draft.version, action: "try" },
        person,
        Effect.succeed("Fox on this computer"),
      );
      yield* commander.watch(machine.threadId, person).pipe(
        Stream.filter(({ plans }) => {
          const results = plans.find(({ planId }) => planId === draft.planId)?.runs[0]?.apps;
          return results?.length === 2 && results.every(({ status }) => status === "working");
        }),
        Stream.runHead,
      );
      yield* Deferred.succeed(gate, undefined);
      const run = yield* newestRun(draft.planId);
      assert.deepEqual(
        run.apps.map(({ stepId, status }) => [stepId, status]),
        [
          ["one", "passed"],
          ["two", "passed"],
        ],
      );
      const [one, two] = run.apps;
      assert.equal(one?.base, two?.base);
      assert.notEqual(one?.commit, two?.commit);
      assert.notEqual(one?.threadId, two?.threadId);
    }).pipe(Effect.provide(machine.server()));
  }),
);

it.live("does not replay work from a closed approval but keeps a trial authorized", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({
      library: { README: "" },
      apps: { shop: { README: "" } },
    });
    yield* Effect.gen(function* () {
      const commander = yield* Commander;
      const store = yield* PlanStore;
      const sql = yield* SqlClient.SqlClient;
      const plan = yield* commander.draft({ threadId: machine.threadId, body: machine.body });
      const approver = { sessionId: person.sessionId, label: "Fox" };
      const head = gitIn(machine.library, "rev-parse", "HEAD").trim();
      yield* store.turnOn(plan.planId, plan.version, approver, head);
      const approval = (yield* store.running)[0]!;
      const record = {
        planId: plan.planId,
        version: plan.version,
        from: head,
        to: head,
        apps: machine.body.apps.map((app) => ({ app, from: head })),
      };
      yield* store.startRun({
        ...record,
        kind: "run",
        runId: "old-run",
        approvalId: approval.approvalId,
      });
      yield* store.claim("old-run", "old-workflow");
      assert.isTrue(yield* store.mayStartAgent("old-run", "old-workflow"));
      // This is the partial state an older server could leave behind when turning off.
      yield* sql`UPDATE commander_plans SET state = 'off' WHERE plan_id = ${plan.planId}`;
      assert.isFalse(yield* store.mayStartAgent("old-run", "old-workflow"));
      yield* commander.lookAtAll();
      assert.equal((yield* commander.get(plan.planId)).runs[0]?.state, "ended");
      assert.deepEqual(machine.started, []);

      yield* store.startTry({ ...record, runId: "trial" }, approver);
      yield* store.claim("trial", "trial-workflow");
      assert.isTrue(yield* store.mayStartAgent("trial", "trial-workflow"));
    }).pipe(Effect.provide(machine.server()));
  }),
);

it.live("records a Git comparison error without launching an agent", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({
      library: { README: "" },
      apps: { shop: { README: "" } },
    });
    yield* Effect.gen(function* () {
      const commander = yield* Commander;
      const store = yield* PlanStore;
      const plan = yield* commander.draft({ threadId: machine.threadId, body: machine.body });
      yield* commander.act(
        { planId: plan.planId, version: plan.version, action: "turn-on" },
        person,
        Effect.succeed("Fox"),
      );
      const approval = (yield* store.running)[0]!;
      yield* store.passOver(plan.planId, approval.approvalId, "missing-commit");
      yield* commander.lookAtAll();
      const after = yield* commander.get(plan.planId);
      assert.equal(after.look?.problem, "git");
      assert.deepEqual(after.runs, []);
      assert.deepEqual(machine.started, []);
    }).pipe(Effect.provide(machine.server()));
  }),
);
