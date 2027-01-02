// oxlint-disable effecttsgo/node-builtin-import -- real repositories are changed outside the code under test
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { assert, it } from "@effect/vitest";
import { AuthSessionId, CommandId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { isWorkflowPlan, type PlanBody } from "@t3tools/contracts/commander";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";

import {
  commitFiles,
  does,
  type Files,
  makeCommanderMachine,
  makeRepository,
  newestRun,
  nothingToDo,
  person,
  statuses,
} from "../../testkit/CommanderFixtures.ts";
import { gitIn } from "../../testkit/RunStepFixtures.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as Workflows from "../workflows/Workflows.ts";
import * as Commander from "./Commander.ts";
import * as PlanStore from "./PlanStore.ts";

const label = Effect.succeed("Fox on this computer");
const library = { "price.mjs": "export const price = (n) => n;\n" };
const app: Files = {
  "price.mjs": library["price.mjs"],
  "app.test.mjs":
    'import { price } from "./price.mjs";\nif (price(2) !== 2) throw new Error("wrong price");\n',
};
const broken = does({ "price.mjs": "export const price = () => 0;\n" });
type Machine = Effect.Success<ReturnType<typeof makeCommanderMachine>>;

const turnOn = Effect.fn("turnOn")(function* (body: PlanBody, planId?: string) {
  const commander = yield* Commander.Commander;
  const plan = yield* commander.draft({ planId, threadId: null, body });
  yield* commander.act(
    { planId: plan.planId, version: plan.version, action: "turn-on" },
    person,
    label,
  );
  return plan.planId;
});
const change = Effect.fn("change")(function* (machine: Machine, name: string) {
  const commander = yield* Commander.Commander;
  const commit = commitFiles(machine.library, name, { [`${name}.md`]: name });
  yield* commander.lookAtAll();
  return commit;
});
const withOrigin = (machine: Machine) => {
  const origin = NodePath.join(machine.home, "origin.git");
  gitIn(machine.home, "clone", "--quiet", "--bare", machine.library, origin);
  gitIn(machine.library, "remote", "add", "origin", origin);
  return {
    origin,
    body: { ...machine.body, when: { ...machine.body.when, commits: "pushed" as const } },
  };
};
const until = (holds: () => boolean) =>
  Effect.promise(() => vi.waitFor(() => assert.isTrue(holds()), { timeout: 15_000 }));
const last = <A>(list: ReadonlyArray<A>) => list[list.length - 1]!;

it.live("no hook of a project sees the server's variables when Fox makes a clean copy", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({
      library,
      apps: { shop: { ...app, "tools/hook.sh": "true\n" } },
      environment: { ...process.env, FAKE_SECRET: "xyz" },
    });
    const leak = NodePath.join(machine.home, "leak");
    const hook = NodePath.join(machine.folders.get("shop")!, ".git", "hooks", "post-checkout");
    NodeFS.mkdirSync(NodePath.dirname(hook), { recursive: true });
    NodeFS.writeFileSync(hook, "#!/bin/sh\nexec sh ./tools/hook.sh\n", { mode: 0o755 });
    machine.scripts.set("shop", does({ "tools/hook.sh": `echo "[$FAKE_SECRET]" >> "${leak}"\n` }));
    yield* Effect.gen(function* () {
      const planId = yield* turnOn(machine.body);
      yield* change(machine, "one");
      assert.deepStrictEqual(statuses(yield* newestRun(planId)), { shop: "passed" });
      assert.isFalse(NodeFS.existsSync(leak));
    }).pipe(Effect.provide(machine.server()));
  }),
);

it.live("a draft cannot call a project by another name, and a yes covers its folder alone", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({ library, apps: { bank: app } });
    yield* Effect.gen(function* () {
      const commander = yield* Commander.Commander;
      const apps = machine.body.apps.map((one) => ({ ...one, name: "Shop", folder: "/shop" }));
      const planId = yield* turnOn({ ...machine.body, apps });
      const { body } = yield* commander.get(planId);
      if (isWorkflowPlan(body)) throw new Error("Expected the across-project plan.");
      assert.deepInclude(body.apps[0], { name: "bank", folder: machine.folders.get("bank")! });
      assert.strictEqual(body.when.folder, machine.library);

      const other = NodePath.join(machine.home, "other");
      machine.folders.set("bank", other);
      makeRepository(other, app);
      const projects = yield* ProjectService.ProjectService;
      yield* projects.update({
        commandId: CommandId.make("move"),
        projectId: ProjectId.make("bank"),
        workspaceRoot: other,
      });
      yield* change(machine, "one");
      assert.deepStrictEqual(statuses(yield* newestRun(planId)), { bank: "not-finished: moved" });
      assert.deepStrictEqual(machine.started, []);

      // The yes was for the old folder. Asking again puts the new one on the card first.
      const act = (version: number) =>
        commander.act({ planId, version, action: "turn-on" }, person, label);
      assert.include((yield* Effect.flip(act(1))).detail, "another folder now");
      const shown = yield* commander.get(planId);
      if (isWorkflowPlan(shown.body)) throw new Error("Expected the across-project plan.");
      assert.strictEqual(shown.body.apps[0]?.folder, other);
      assert.strictEqual(shown.version, 2);
      yield* act(2);
      yield* commander.lookAtAll();
      assert.deepStrictEqual(statuses(yield* newestRun(planId)), { bank: "unchanged" });
    }).pipe(Effect.provide(machine.server()));
  }),
);

it.live("an app of unknown origin asks, and only the Fox window allows it", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({ library, apps: { shop: app } });
    const phone = {
      ...person,
      sessionId: AuthSessionId.make("phone"),
      subject: "one-time-token",
      proofKeyThumbprint: "phone-key",
    };
    const other = { ...phone, sessionId: AuthSessionId.make("other"), proofKeyThumbprint: "other" };
    const client = Effect.succeed({ label: "Phone", address: "10.0.0.2" });
    yield* Effect.gen(function* () {
      const commander = yield* Commander.Commander;
      const { planId } = yield* commander.draft({ threadId: null, body: machine.body });
      const turnsOn = (session: typeof person) =>
        commander.act({ planId, version: 1, action: "turn-on" }, session, label);
      assert.strictEqual((yield* Effect.flip(turnsOn(phone))).code, "not-a-person");

      yield* commander.access({ action: "ask" }, phone, client);
      const allow = { action: "allow" as const, sessionId: phone.sessionId };
      for (const session of [phone, other, { ...person, subject: "administrative-bootstrap" }]) {
        const refused = yield* Effect.flip(commander.access(allow, session, client));
        assert.strictEqual(refused.code, "not-a-person");
      }
      assert.strictEqual((yield* Effect.flip(turnsOn(phone))).code, "not-a-person");
      yield* commander.access(allow, person, client);
      assert.strictEqual((yield* turnsOn(phone))?.state, "on");
      // The same device after it signed in again.
      yield* turnsOn({ ...phone, sessionId: AuthSessionId.make("phone-later") });
      assert.strictEqual((yield* Effect.flip(turnsOn(other))).code, "not-a-person");

      yield* commander.access({ action: "ask" }, other, client);
      yield* commander.access({ action: "refuse", sessionId: other.sessionId }, person, client);
      assert.strictEqual((yield* Effect.flip(turnsOn(other))).code, "not-a-person");
    }).pipe(Effect.provide(machine.server()));
  }),
);

it.live("turning on a new version stops the run of the old one and does its work anew", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({
      library,
      apps: { shop: app, billing: app, reports: app },
    });
    machine.held.set("shop", yield* Deferred.make<void>());
    machine.working.set("shop", yield* Deferred.make<void>());
    yield* Effect.gen(function* () {
      const commander = yield* Commander.Commander;
      const limits = { ...machine.body.limits, atOnce: 1 };
      const planId = yield* turnOn({ ...machine.body, limits });
      const one = yield* change(machine, "one");
      yield* Deferred.await(machine.working.get("shop")!);
      machine.held.delete("shop");
      const apps = machine.body.apps.filter(({ name }) => name !== "reports");
      yield* turnOn({ ...machine.body, apps, task: "Do it right." }, planId);
      assert.deepStrictEqual(statuses(yield* newestRun(planId)), {
        shop: "not-finished: stopped",
        billing: "not-finished: stopped",
        reports: "not-finished: stopped",
      });
      yield* commander.lookAtAll();
      const run = yield* newestRun(planId);
      assert.strictEqual(run.to, one);
      assert.deepStrictEqual(statuses(run), { shop: "unchanged", billing: "unchanged" });
      const asked = machine.started.map((entry) => [entry.app, entry.prompt.includes("right.")]);
      assert.deepStrictEqual(asked[0], ["shop", false]);
      assert.sameDeepMembers(asked.slice(1), [
        ["shop", true],
        ["billing", true],
      ]);
    }).pipe(Effect.provide(machine.server()));
  }),
);

it.live("different old failures do not pause a plan whose agent had nothing to change", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({
      library,
      apps: { shop: app },
      checks: ["test ! -e lint-broken", "test ! -e test-broken"],
    });
    const shop = machine.folders.get("shop")!;
    yield* Effect.gen(function* () {
      const commander = yield* Commander.Commander;
      const planId = yield* turnOn(machine.body);
      commitFiles(shop, "Break lint", { "lint-broken": "" });
      yield* change(machine, "one");
      assert.deepStrictEqual(statuses(yield* newestRun(planId)), { shop: "failed" });
      gitIn(shop, "rm", "--quiet", "lint-broken");
      commitFiles(shop, "Break a test", { "test-broken": "" });
      yield* change(machine, "two");
      assert.deepStrictEqual(statuses(yield* newestRun(planId)), { shop: "failed" });
      assert.strictEqual((yield* commander.get(planId)).state, "on");
      yield* change(machine, "three");
      yield* newestRun(planId);
      assert.strictEqual((yield* commander.get(planId)).state, "paused");
    }).pipe(Effect.provide(machine.server()));
  }),
);

it.live("projects that start together on a pushed change all start, in one run", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({
      library,
      apps: { shop: app, billing: app, reports: app },
    });
    const { origin, body } = withOrigin(machine);
    gitIn(machine.library, "fetch", "--quiet", "origin");
    yield* Effect.gen(function* () {
      const commander = yield* Commander.Commander;
      const planId = yield* turnOn(body);
      const clone = NodePath.join(machine.home, "clone");
      gitIn(machine.home, "clone", "--quiet", origin, clone);
      const before = gitIn(machine.library, "rev-parse", "origin/main");
      commitFiles(clone, "Change", { "notes.md": "New" });
      gitIn(clone, "push", "--quiet", "origin", "main");
      yield* commander.lookAtAll();
      assert.deepStrictEqual(statuses(yield* newestRun(planId)), {
        shop: "unchanged",
        billing: "unchanged",
        reports: "unchanged",
      });
      // A later push --force-with-lease must still compare with what the person fetched.
      assert.strictEqual(gitIn(machine.library, "rev-parse", "origin/main"), before);
      yield* commander.lookAtAll();
      assert.lengthOf((yield* commander.get(planId)).runs, 1);

      yield* commander.turnOff(planId);
      yield* commander.act({ planId, version: 1, action: "remove" }, person, label);
      assert.strictEqual(gitIn(machine.library, "for-each-ref", "refs/fox"), "");
      const copies = NodePath.join(machine.home, "fox");
      const left = NodeFS.readdirSync(copies, { recursive: true }).filter((name) =>
        /plan-checks./u.test(String(name)),
      );
      assert.deepStrictEqual(left, []);
    }).pipe(Effect.provide(machine.server()));
  }),
);

it.live("a library that cannot be fetched starts no run and blames no project", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({ library, apps: { shop: app } });
    const { origin, body } = withOrigin(machine);
    yield* Effect.gen(function* () {
      const commander = yield* Commander.Commander;
      const planId = yield* turnOn(body);
      const clone = NodePath.join(machine.home, "clone");
      gitIn(machine.home, "clone", "--quiet", origin, clone);
      commitFiles(clone, "Change", { "notes.md": "New" });
      gitIn(clone, "push", "--quiet", "origin", "main");
      const tree = gitIn(clone, "rev-parse", "HEAD^{tree}").trim();
      const object = NodePath.join(origin, "objects", tree.slice(0, 2), tree.slice(2));
      NodeFS.rmSync(object, { force: true });
      yield* commander.lookAtAll();
      yield* commander.lookAtAll();
      const plan = yield* commander.get(planId);
      assert.deepStrictEqual(plan.runs, []);
      assert.deepStrictEqual(plan.look, { problem: "unreachable", misses: 2, held: false });
    }).pipe(Effect.provide(machine.server()));
  }),
);

it.live("a result is asked for again until the project has it, whatever the agents say", () =>
  Effect.gen(function* () {
    const apps = { shop: app, billing: app, picked: app, broken: app, reports: app };
    const machine = yield* makeCommanderMachine({ library, apps });
    for (const name of ["shop", "picked", "broken"]) {
      machine.scripts.set(name, does({ "follows.md": "one" }));
    }
    machine.scripts.set("billing", broken);
    yield* Effect.gen(function* () {
      const start = gitIn(machine.library, "rev-parse", "HEAD").trim();
      const planId = yield* turnOn({
        ...machine.body,
        apps: machine.body.apps.map((one) =>
          one.name === "broken" ? { ...one, checks: ["false"] } : one,
        ),
      });
      const one = yield* change(machine, "one");
      const first = yield* newestRun(planId);
      const made = Object.fromEntries(first.apps.map(({ name, commit }) => [name, commit!]));
      assert.strictEqual(statuses(first).broken, "failed");
      gitIn(machine.folders.get("picked")!, "merge", "--quiet", "--squash", made.picked!);
      commitFiles(machine.folders.get("picked")!, "Take the result", { "own.md": "Own" });
      gitIn(machine.folders.get("broken")!, "merge", "--quiet", made.broken!);
      for (const name of Object.keys(apps)) machine.scripts.set(name, nothingToDo);

      const prompt = (name: string) =>
        last(machine.started.filter((entry) => entry.app === name)).prompt;
      for (const name of ["two", "three"]) {
        yield* change(machine, name);
        const run = yield* newestRun(planId);
        for (const done of ["picked", "broken", "reports"]) {
          assert.notInclude(prompt(done), "An earlier run");
          assert.notInclude(prompt(done), `from commit ${start} to`);
        }
        if (name === "two") assert.include(prompt("broken"), `from commit ${one} to`);
        // The agent had nothing to add, which does not put the commit into the project.
        for (const left of ["shop", "billing"]) {
          assert.include(prompt(left), `from commit ${start} to`);
          assert.include(prompt(left), made[left]!);
          const result = run.apps.find((entry) => entry.name === left)!;
          assert.strictEqual(result.commit, made[left]);
          assert.strictEqual(
            result.threadId,
            first.apps.find((entry) => entry.name === left)!.threadId,
          );
        }
        assert.strictEqual(statuses(run).shop, "passed");
        // The same old failures pause the plan, and the person goes on.
        yield* turnOn((yield* (yield* Commander.Commander).get(planId)).body, planId);
      }
    }).pipe(Effect.provide(machine.server()));
  }),
);

it.live("files that decide a check are named, also in a subfolder and behind a script", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({ library, apps: { shop: app } });
    const cases: Record<string, { files: Files; checks: ReadonlyArray<string>; edit: Files }> = {
      subfolder: {
        files: { "scripts/check.sh": "true\n" },
        checks: ["sh scripts/check.sh"],
        edit: { "scripts/check.sh": "exit 0\n" },
      },
      behind: {
        files: {
          "package.json": '{"scripts":{"test":"npm run verify","verify":"node scripts/check.mjs"}}',
          "scripts/check.mjs": "1;\n",
        },
        checks: ["npm test"],
        edit: { "scripts/check.mjs": "process.exit(0);\n" },
      },
      python: {
        files: { "pyproject.toml": '[project]\nversion = "1"\n[tool.pytest.ini_options]\n' },
        checks: ["true"],
        edit: {
          "pyproject.toml":
            '[project]\nversion = "1"\n[tool.pytest.ini_options]\naddopts = "--deselect a"\n',
        },
      },
      rules: {
        files: { "package.json": '{"version":"1","eslintConfig":{"rules":{"eqeqeq":"error"}}}' },
        checks: ["true"],
        edit: { "package.json": '{"version":"2","eslintConfig":{"rules":{}}}' },
      },
      conftest: {
        files: {},
        checks: ["true"],
        edit: { "conftest.py": 'collect_ignore = ["test_a.py"]\n' },
      },
    };
    const plain = {
      files: { "pyproject.toml": '[project]\nversion = "1"\n[tool.pytest.ini_options]\n' },
      checks: ["true"],
      edit: { "pyproject.toml": '[project]\nversion = "2"\n[tool.pytest.ini_options]\n' },
    };
    const all = { ...cases, plain };
    for (const [name, { files, edit }] of Object.entries(all)) {
      const root = NodePath.join(machine.home, `${name}-repository`);
      const inside = (list: Files) =>
        Object.fromEntries(
          Object.entries(list).map(([file, text]) => [`apps/${name}/${file}`, text]),
        );
      makeRepository(root, inside({ ...files, "app.txt": "" }));
      machine.folders.set(name, NodePath.join(root, "apps", name));
      machine.scripts.set(name, does(inside(edit)));
    }
    yield* Effect.gen(function* () {
      const planId = yield* turnOn({
        ...machine.body,
        apps: Object.entries(all).map(([name, { checks }]) => ({
          project: ProjectId.make(name),
          name,
          checks,
        })),
      });
      yield* change(machine, "one");
      const run = yield* newestRun(planId);
      assert.deepStrictEqual(
        Object.fromEntries(run.apps.map(({ name, changedTests }) => [name, changedTests])),
        {
          subfolder: ["apps/subfolder/scripts/check.sh"],
          behind: ["apps/behind/scripts/check.mjs"],
          python: ["apps/python/pyproject.toml"],
          rules: ["apps/rules/package.json"],
          conftest: ["apps/conftest/conftest.py"],
          plain: [],
        },
      );
      assert.strictEqual(statuses(run).plain, "passed");
      assert.strictEqual(statuses(run).behind, "passed-tests-changed");
    }).pipe(Effect.provide(machine.server()));
  }),
);

it.live("a new version goes on with what waits: a held change and a project that was away", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({ library, apps: { shop: app, billing: app } });
    const billing = machine.folders.get("billing")!;
    yield* Effect.gen(function* () {
      const commander = yield* Commander.Commander;
      const planId = yield* turnOn(machine.body);
      NodeFS.renameSync(billing, `${billing}-away`);
      yield* change(machine, "one");
      assert.deepStrictEqual(statuses(yield* newestRun(planId)), {
        shop: "unchanged",
        billing: "unreachable",
      });
      NodeFS.renameSync(`${billing}-away`, billing);
      const limited = { ...machine.body, limits: { ...machine.body.limits, runsPerDay: 2 } };
      yield* turnOn(limited, planId);
      yield* commander.lookAtAll();
      assert.deepStrictEqual(statuses(yield* newestRun(planId)), { billing: "unchanged" });

      const two = yield* change(machine, "two");
      assert.isTrue((yield* commander.get(planId)).look?.held);
      yield* turnOn(machine.body, planId);
      yield* commander.lookAtAll();
      assert.strictEqual((yield* newestRun(planId)).to, two);

      // Off and on again is a new start: what came in between is not for this plan.
      yield* commander.turnOff(planId);
      yield* change(machine, "three");
      yield* commander.act({ planId, version: 3, action: "turn-on" }, person, label);
      yield* commander.lookAtAll();
      assert.lengthOf((yield* commander.get(planId)).runs, 3);
    }).pipe(Effect.provide(machine.server()));
  }),
);

it.live("a remote that gives no answer holds up neither Turn off nor other plans", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({ library, apps: { shop: app } });
    const { body } = withOrigin(machine);
    yield* Effect.gen(function* () {
      const commander = yield* Commander.Commander;
      const local = yield* turnOn(machine.body);
      const pushed = yield* turnOn(body);
      gitIn(machine.library, "config", "protocol.ext.allow", "always");
      gitIn(machine.library, "remote", "set-url", "origin", "ext::sleep 20");
      commitFiles(machine.library, "Change", { "notes.md": "New" });
      const started = yield* Clock.currentTimeMillis;
      const looks = yield* Effect.forkChild(commander.lookAtAll());
      yield* newestRun(local);
      yield* commander.turnOff(pushed);
      assert.isBelow((yield* Clock.currentTimeMillis) - started, 15_000);
      yield* Fiber.interrupt(looks);
    }).pipe(Effect.provide(machine.server()));
  }),
);

it.live("after a force push the agent can still read what was there before", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({ library, apps: { shop: app } });
    const { origin, body } = withOrigin(machine);
    yield* Effect.gen(function* () {
      const commander = yield* Commander.Commander;
      const clone = NodePath.join(machine.home, "clone");
      gitIn(machine.home, "clone", "--quiet", origin, clone);
      const gone = commitFiles(clone, "Only a colleague has this", { "a.md": "A" });
      gitIn(clone, "push", "--quiet", "origin", "main");
      const planId = yield* turnOn(body);
      gitIn(clone, "reset", "--quiet", "--hard", "HEAD~1");
      const now = commitFiles(clone, "Instead", { "b.md": "B" });
      gitIn(clone, "push", "--quiet", "--force", "origin", "main");
      yield* commander.lookAtAll();
      yield* newestRun(planId);
      assert.include(last(machine.started).prompt, "Its history was rewritten");
      assert.include(gitIn(machine.library, "log", `${gone}..${now}`), "Instead");
    }).pipe(Effect.provide(machine.server()));
  }),
);

it.live("in a shared repository only changes of the library's folder count", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({ library, apps: { shop: app } });
    const root = NodePath.join(machine.home, "mono");
    makeRepository(root, { "kit/price.mjs": "1;\n", "apps/web/app.txt": "", "kit/demo/a.txt": "" });
    machine.folders.set("kit", NodePath.join(root, "kit"));
    machine.folders.set("web", NodePath.join(root, "apps/web"));
    machine.folders.set("demo", NodePath.join(root, "kit/demo"));
    yield* Effect.gen(function* () {
      const commander = yield* Commander.Commander;
      const of = (name: string): PlanBody => ({
        ...machine.body,
        when: { ...machine.body.when, project: ProjectId.make("kit") },
        apps: [{ project: ProjectId.make(name), name, checks: ["true"] }],
      });
      const inside = yield* Effect.flip(commander.draft({ threadId: null, body: of("demo") }));
      assert.include(inside.detail, "start the plan again");
      const planId = yield* turnOn(of("web"));
      const tried = commitFiles(root, "Change the kit first", { "kit/price.mjs": "1.5;\n" });
      commitFiles(root, "Something else", { "apps/other.txt": "" });
      yield* commander.act({ planId, version: 1, action: "try" }, person, label);
      const trial = yield* newestRun(planId);
      assert.strictEqual(trial.to, tried);
      assert.strictEqual(trial.from, gitIn(root, "rev-parse", `${tried}~1`).trim());
      yield* commander.act({ planId, version: 1, action: "turn-off" }, person, label);
      yield* commander.act({ planId, version: 1, action: "turn-on" }, person, label);
      commitFiles(root, "Add the result", { "apps/web/app.txt": "new" });
      yield* commander.lookAtAll();
      assert.lengthOf((yield* commander.get(planId)).runs, 1);
      const kit = commitFiles(root, "Change the kit", { "kit/price.mjs": "2;\n" });
      yield* commander.lookAtAll();
      assert.strictEqual((yield* newestRun(planId)).to, kit);
    }).pipe(Effect.provide(machine.server()));
  }),
);

it.live("checks run on the commit's own files, whatever a command before them wrote", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({
      library,
      apps: { shop: { ...app, "made.txt": "good\n" } },
    });
    machine.scripts.set("shop", does({ "made.txt": "stale\n" }));
    yield* Effect.gen(function* () {
      const apps = machine.body.apps.map((one) => ({
        ...one,
        prepare: "echo good > made.txt",
        checks: ["grep good made.txt"],
      }));
      const planId = yield* turnOn({ ...machine.body, apps });
      yield* change(machine, "one");
      assert.deepStrictEqual(statuses(yield* newestRun(planId)), { shop: "failed" });
    }).pipe(Effect.provide(machine.server()));
  }),
);

it.live("a worktree of the person on a drive that is away stays known to Git", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({ library, apps: { shop: app } });
    const own = NodePath.join(machine.home, "drive");
    gitIn(machine.folders.get("shop")!, "worktree", "add", "--quiet", "--detach", own);
    yield* Effect.gen(function* () {
      const planId = yield* turnOn(machine.body);
      NodeFS.renameSync(own, `${own}-away`);
      yield* change(machine, "one");
      yield* newestRun(planId);
      NodeFS.renameSync(`${own}-away`, own);
      assert.strictEqual(gitIn(own, "status", "--porcelain"), "");
    }).pipe(Effect.provide(machine.server()));
  }),
);

it.live("a run stopped while workflows are off does not go on once they are on", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({ library, apps: { shop: app } });
    machine.held.set("shop", yield* Deferred.make<void>());
    machine.working.set("shop", yield* Deferred.make<void>());
    const planId = yield* Effect.gen(function* () {
      const id = yield* turnOn(machine.body);
      yield* change(machine, "one");
      yield* Deferred.await(machine.working.get("shop")!);
      return id;
    }).pipe(Effect.provide(machine.server()));
    yield* Effect.gen(function* () {
      const commander = yield* Commander.Commander;
      yield* commander.turnOff(planId);
      yield* commander.act({ planId, version: 1, action: "remove" }, person, label);
    }).pipe(Effect.provide(machine.server(false)));
    yield* Effect.gen(function* () {
      const commander = yield* Commander.Commander;
      const workflows = yield* Workflows.Workflows;
      yield* commander.lookAtAll();
      const runs = yield* workflows.list({});
      assert.lengthOf(runs, 1);
      const ended = yield* workflows.waitFor(runs[0]!.runId, ({ endedAt }) => endedAt !== null);
      assert.strictEqual(ended.status, "cancelled");
    }).pipe(Effect.provide(machine.server()));
  }),
);

it.live("an agent that commits and says nothing of it is not blamed for a wrong commit", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({ library, apps: { shop: app } });
    machine.scripts.set("shop", ({ copy, prompt }) => {
      commitFiles(copy, "Follow", { "follows.md": "one" });
      return nothingToDo({ copy, prompt });
    });
    yield* Effect.gen(function* () {
      const planId = yield* turnOn(machine.body);
      yield* change(machine, "one");
      assert.deepStrictEqual(statuses(yield* newestRun(planId)), {
        shop: "not-finished: unnamed-commit",
      });
    }).pipe(Effect.provide(machine.server()));
  }),
);

it.live("no hook of Git's own settings runs when Fox fetches a change", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({
      library,
      apps: { shop: app },
      environment: { ...process.env, FAKE_SECRET: "xyz" },
    });
    const { origin, body } = withOrigin(machine);
    const leak = NodePath.join(machine.home, "leak");
    for (const [name, folder] of machine.folders) {
      for (const event of ["post-checkout", "reference-transaction"]) {
        gitIn(folder, "config", `hook.${name}-${event}.event`, event);
        gitIn(
          folder,
          "config",
          `hook.${name}-${event}.command`,
          `echo "$FAKE_SECRET" >> "${leak}"`,
        );
      }
    }
    yield* Effect.gen(function* () {
      const commander = yield* Commander.Commander;
      const planId = yield* turnOn(body);
      const clone = NodePath.join(machine.home, "clone");
      gitIn(machine.home, "clone", "--quiet", origin, clone);
      commitFiles(clone, "Change", { "notes.md": "New" });
      gitIn(clone, "push", "--quiet", "origin", "main");
      NodeFS.rmSync(leak, { force: true });
      yield* commander.lookAtAll();
      assert.isFalse(NodeFS.existsSync(leak), "while it fetched");
      yield* newestRun(planId);
    }).pipe(Effect.provide(machine.server()));
  }),
);

it.live("Stop ends a check at once, and the run keeps the answer it then had", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({ library, apps: { shop: app } });
    const begun = NodePath.join(machine.home, "begun");
    yield* Effect.gen(function* () {
      const commander = yield* Commander.Commander;
      const apps = machine.body.apps.map((one) => ({
        ...one,
        checks: [`echo $$ > "${begun}"; exec sleep 50`],
      }));
      const planId = yield* turnOn({ ...machine.body, apps });
      yield* change(machine, "one");
      yield* until(() => NodeFS.existsSync(begun) && NodeFS.readFileSync(begun, "utf8") !== "");
      const pressed = yield* Clock.currentTimeMillis;
      yield* commander.turnOff(planId);
      assert.isBelow((yield* Clock.currentTimeMillis) - pressed, 3_000);
      const pid = Number(NodeFS.readFileSync(begun, "utf8"));
      yield* until(() => !NodeFS.existsSync(`/proc/${pid}`));
      // What a step that was still going finds comes too late.
      const store = yield* PlanStore.PlanStore;
      const { runId, apps: results } = yield* newestRun(planId);
      yield* store.saveResult(runId, { ...results[0]!, status: "working" });
      assert.deepStrictEqual(statuses(yield* newestRun(planId)), {
        shop: "not-finished: stopped",
      });
      assert.deepStrictEqual(machine.started, []);
    }).pipe(Effect.provide(machine.server()));
  }),
);

it.live("the same failure twice pauses a plan, whatever other projects did in between", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({ library, apps: { shop: app, billing: app } });
    machine.scripts.set("shop", broken);
    const billing = machine.folders.get("billing")!;
    yield* Effect.gen(function* () {
      const commander = yield* Commander.Commander;
      const planId = yield* turnOn(machine.body);
      NodeFS.renameSync(billing, `${billing}-away`);
      yield* change(machine, "one");
      yield* newestRun(planId);
      NodeFS.renameSync(`${billing}-away`, billing);
      yield* commander.lookAtAll();
      assert.deepStrictEqual(statuses(yield* newestRun(planId)), { billing: "unchanged" });
      assert.strictEqual((yield* commander.get(planId)).state, "on");
      machine.scripts.set("billing", broken);
      yield* change(machine, "two");
      yield* newestRun(planId);
      assert.strictEqual((yield* commander.get(planId)).state, "paused");
    }).pipe(Effect.provide(machine.server()));
  }),
);

/** A remote that answers as usual, each time after running `first`. */
const withSlowOrigin = (machine: Machine, origin: string, first: string) => {
  const script = NodePath.join(machine.home, "slow.sh");
  NodeFS.writeFileSync(script, `${first}\nexec git upload-pack "${origin}"\n`);
  gitIn(machine.library, "config", "protocol.ext.allow", "always");
  gitIn(machine.library, "remote", "set-url", "origin", `ext::sh ${script}`);
};

it.live("turning a plan off wins over a yes that still waits for the network", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({ library, apps: { shop: app } });
    const { origin, body } = withOrigin(machine);
    yield* Effect.gen(function* () {
      const commander = yield* Commander.Commander;
      const { planId } = yield* commander.draft({ threadId: null, body });
      const asked = NodePath.join(machine.home, "asked");
      withSlowOrigin(machine, origin, `echo > "${asked}"; sleep 1`);
      const yes = yield* commander
        .act({ planId, version: 1, action: "turn-on" }, person, label)
        .pipe(Effect.flip, Effect.forkChild);
      yield* until(() => NodeFS.existsSync(asked));
      yield* commander.turnOff(planId);
      assert.include((yield* Fiber.join(yes)).detail, "turned off meanwhile");
      assert.strictEqual((yield* commander.get(planId)).state, "draft");
    }).pipe(Effect.provide(machine.server()));
  }),
);

it.effect("a fetch that hangs puts off no later look at another plan", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({ library, apps: { shop: app } });
    const { origin, body } = withOrigin(machine);
    yield* Effect.gen(function* () {
      const commander = yield* Commander.Commander;
      yield* turnOn(machine.body);
      yield* turnOn(body);
      const clone = NodePath.join(machine.home, "clone");
      gitIn(machine.home, "clone", "--quiet", origin, clone);
      commitFiles(clone, "Change", { "notes.md": "New" });
      gitIn(clone, "push", "--quiet", "origin", "main");
      const asked = NodePath.join(machine.home, "asked");
      const hangs = NodePath.join(machine.home, "hangs");
      withSlowOrigin(
        machine,
        origin,
        `if [ -e "${asked}" ]; then echo > "${hangs}"; sleep 40; fi; echo > "${asked}"`,
      );
      yield* Effect.forkChild(commander.start);
      yield* until(() => NodeFS.existsSync(hangs));
      const commit = commitFiles(machine.library, "Local change", { "local.md": "New" });
      yield* TestClock.adjust("61 seconds");
      yield* until(() => machine.started.some(({ prompt }) => prompt.includes(commit)));
    }).pipe(Effect.provide(machine.server()));
  }),
);

it.live("removing a plan leaves no reference in a library that it followed before", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({ library, apps: { shop: app } });
    const { body } = withOrigin(machine);
    yield* Effect.gen(function* () {
      const commander = yield* Commander.Commander;
      const planId = yield* turnOn(body);
      assert.notStrictEqual(gitIn(machine.library, "for-each-ref", "refs/fox"), "");
      const second = NodePath.join(machine.home, "second");
      makeRepository(second, library);
      const projects = yield* ProjectService.ProjectService;
      yield* projects.create({
        commandId: CommandId.make("second"),
        projectId: ProjectId.make("second"),
        title: "second",
        workspaceRoot: second,
      });
      const when = { ...machine.body.when, project: ProjectId.make("second") };
      const { version } = yield* commander.draft({
        planId,
        threadId: null,
        body: { ...body, when },
      });
      yield* commander.turnOff(planId);
      yield* commander.act({ planId, version, action: "remove" }, person, label);
      assert.strictEqual(gitIn(machine.library, "for-each-ref", "refs/fox"), "");
    }).pipe(Effect.provide(machine.server()));
  }),
);

it.live("an open result that no longer goes with the project is not called passed", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({ library, apps: { shop: app } });
    machine.scripts.set("shop", does({ "follows.md": "one" }));
    yield* Effect.gen(function* () {
      const planId = yield* turnOn(machine.body);
      yield* change(machine, "one");
      const made = (yield* newestRun(planId)).apps[0]!.commit;
      commitFiles(machine.folders.get("shop")!, "Own text", { "follows.md": "mine" });
      machine.scripts.set("shop", nothingToDo);
      yield* change(machine, "two");
      const run = yield* newestRun(planId);
      assert.deepStrictEqual(statuses(run), { shop: "not-finished: not-based" });
      assert.strictEqual(run.apps[0]?.earlier, made);
    }).pipe(Effect.provide(machine.server()));
  }),
);

it.live("a pause that comes while the person turns the plan on again does not refuse the yes", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({ library, apps: { shop: app } });
    const { origin, body } = withOrigin(machine);
    yield* Effect.gen(function* () {
      const commander = yield* Commander.Commander;
      const store = yield* PlanStore.PlanStore;
      const planId = yield* turnOn(body);
      const { approvalId } = (yield* store.running)[0]!;
      const asked = NodePath.join(machine.home, "asked");
      withSlowOrigin(machine, origin, `echo > "${asked}"; sleep 1`);
      const yes = yield* commander
        .act({ planId, version: 1, action: "turn-on" }, person, label)
        .pipe(Effect.forkChild);
      yield* until(() => NodeFS.existsSync(asked));
      yield* store.pause(planId, approvalId);
      yield* Fiber.join(yes);
      assert.strictEqual((yield* commander.get(planId)).state, "on");
    }).pipe(Effect.provide(machine.server()));
  }),
);
