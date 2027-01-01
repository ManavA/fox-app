// oxlint-disable effecttsgo/node-builtin-import -- real repositories are changed outside the code under test
import * as NodeFS from "node:fs";

import { assert, it } from "@effect/vitest";
import type { PlanRun } from "@t3tools/contracts/commander";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";

import {
  commitFiles,
  does,
  type Files,
  makeCommanderMachine,
  newestRun,
  nothingToDo,
  person,
  type Script,
  statuses,
  writeFiles,
} from "../../testkit/CommanderFixtures.ts";
import { gitIn } from "../../testkit/RunStepFixtures.ts";
import * as Commander from "./Commander.ts";

const label = Effect.succeed("Fox on this computer");
const first = "export const price = (amount) => `${amount} EUR`;\n";
const packageJson = (test: string, library: string) =>
  `${JSON.stringify({ scripts: { test }, dependencies: { price: library } })}\n`;
const sample = (amount: number): Files => ({
  "price.mjs": first,
  "app.mjs": `import { price } from "./price.mjs";\nexport const total = () => price(${amount});\n`,
  "app.test.mjs": `import { total } from "./app.mjs";\nif (total() !== "${amount} EUR") throw new Error("total is " + total());\n`,
  "package.json": packageJson("node app.test.mjs", "1.0.0"),
});
const amounts = { shop: 2, billing: 30, reports: 400 };
type App = keyof typeof amounts;
const APPS: ReadonlyArray<App> = ["shop", "billing", "reports"];

const second = "export const format = (amount) => `${amount} EUR`;\n";
const moved = (app: App): Files => ({
  "price.mjs": second,
  "app.mjs": `import { format } from "./price.mjs";\nexport const total = () => format(${amounts[app]});\n`,
  "package.json": packageJson("node app.test.mjs", "2.0.0"),
});
const says =
  (report: { outcome: string; commit: string | null; summary: string }): Script =>
  () => ({ report });

/** Ten changes of one library over three apps, in the order they come, each with what must be said. */
it.live("ten library changes end with the right answer for every app", () =>
  Effect.gen(function* () {
    const machine = yield* makeCommanderMachine({
      library: { "price.mjs": first },
      apps: Object.fromEntries(APPS.map((app) => [app, sample(amounts[app])])),
      checks: ["node --run test"],
    });
    const script = (scripts: Partial<Record<App, Script>>, others: (app: App) => Script) =>
      APPS.forEach((app) => machine.scripts.set(app, scripts[app] ?? others(app)));
    const adapts = (app: App) => does(moved(app));
    const results: Array<readonly [string, Record<string, string>]> = [];
    let planId = "";

    const boot = Effect.fnUntraced(function* () {
      const scope = yield* Scope.make();
      const context = yield* Layer.buildWithScope(machine.server(), scope);
      return { context, close: Scope.close(scope, Exit.void) };
    });
    let server = yield* boot();
    const here = <A, E>(effect: Effect.Effect<A, E, Commander.Commander>) =>
      Effect.suspend(() => Effect.provide(effect, server.context));
    const look = here(Effect.flatMap(Commander.Commander, ({ lookAtAll }) => lookAtAll()));
    const ended = Effect.fnUntraced(function* (what: string) {
      const run: PlanRun = yield* here(newestRun(planId));
      results.push([what, statuses(run)]);
      return run;
    });
    const change = (message: string, files: Files) => commitFiles(machine.library, message, files);

    planId = yield* here(
      Effect.gen(function* () {
        const commander = yield* Commander.Commander;
        const plan = yield* commander.draft({ threadId: null, body: machine.body });
        yield* commander.act({ planId: plan.planId, version: 1, action: "turn-on" }, person, label);
        return plan.planId;
      }),
    );
    // What was there before the yes starts nothing.
    yield* look;
    assert.deepStrictEqual(machine.started, []);

    change("Rename price to format", { "price.mjs": second });
    script({}, adapts);
    yield* look;
    const renamed = yield* ended("1. Function renamed, every app follows");
    assert.isTrue(renamed.apps.every(({ changedTests }) => changedTests.length === 0));

    change("Explain format", { "README.md": "format(amount)\n" });
    script({}, () => nothingToDo);
    yield* look;
    yield* ended("2. Only the library's text changed");

    change("Note one", { "README.md": "one\n" });
    script({ billing: does({ "price.mjs": second }) }, adapts);
    yield* look;
    const broken = yield* ended("3. An agent breaks a test and says done");
    assert.include(broken.apps[1]?.after[0]?.output ?? "", "SyntaxError");

    change("Note two", { "README.md": "two\n" });
    const claim = { outcome: "done", summary: "All tests pass." };
    script(
      {
        shop: says({ ...claim, commit: "0123456789012345678901234567890123456789" }),
        billing: says({ ...claim, commit: null }),
        reports: ({ copy }) => {
          const work = does(moved("reports"))({ copy, prompt: "" });
          writeFiles(copy, { "app.mjs": "export const total = () => 'later';\n" });
          return work;
        },
      },
      adapts,
    );
    yield* look;
    yield* ended("4. False done: made-up commit, no commit, work left uncommitted");

    change("Note three", { "README.md": "three\n" });
    const reports = machine.folders.get("reports")!;
    NodeFS.renameSync(reports, `${reports}-away`);
    script({}, adapts);
    yield* look;
    yield* ended("5. The folder of one app is away");
    yield* look;
    const soFar = machine.started.length;
    NodeFS.renameSync(`${reports}-away`, reports);
    yield* look;
    yield* ended("5b. It is back, without a new change");
    assert.lengthOf(machine.started, soFar + 1);

    change("Note four", { "README.md": "four\n" });
    const release = yield* Deferred.make<void>();
    machine.held.set("billing", release);
    machine.working.set("billing", yield* Deferred.make<void>());
    const before = machine.started.length;
    yield* look;
    yield* Deferred.await(machine.working.get("billing")!);
    yield* server.close;
    yield* Deferred.succeed(release, undefined);
    server = yield* boot();
    yield* look;
    yield* ended("6. Fox restarts while an agent works");
    assert.lengthOf(machine.started, before + 3);

    change("Note five", { "README.md": "five\n" });
    script(
      {
        shop: does({
          ...moved("shop"),
          "app.test.mjs": 'import { total } from "./app.mjs";\ntotal();\n',
        }),
        billing: does({ ...moved("billing"), "package.json": packageJson("node -e 0", "2.0.0") }),
      },
      adapts,
    );
    yield* look;
    const weaker = yield* ended("7. Agents change a test and what the check runs");
    assert.deepStrictEqual(
      weaker.apps.map(({ changedTests }) => changedTests),
      [["app.test.mjs"], ["package.json"], []],
    );

    change("Note six", { "README.md": "six\n" });
    script(
      {
        billing: says({ outcome: "stuck", commit: null, summary: "Which currency?" }),
        reports: () => ({ report: null, ending: "failed" }),
      },
      adapts,
    );
    yield* look;
    const stuck = yield* ended("8. One agent is stuck, one breaks off");
    assert.strictEqual(stuck.apps[1]?.detail, "Which currency?");

    change("Note seven", { "README.md": "seven\n" });
    const last = change("Note eight", { "README.md": "eight\n" });
    script({}, adapts);
    yield* look;
    const both = yield* ended("9. Two changes between two looks are one run");
    assert.deepStrictEqual([both.from, both.to], [stuck.to, last]);

    change("Note nine", { "README.md": "nine\n" });
    const shop = machine.folders.get("shop")!;
    commitFiles(shop, "Break it", { "app.test.mjs": 'throw new Error("broken before");\n' });
    script({ shop: nothingToDo }, adapts);
    yield* look;
    const old = yield* ended("10. A test was broken before, and the agent leaves it");
    assert.strictEqual(old.apps[0]?.before[0]?.status, "failed");
    yield* server.close;

    const all = (status: string) => Object.fromEntries(APPS.map((app) => [app, status]));
    assert.deepStrictEqual(
      results.map(([, apps]) => apps),
      [
        all("passed"),
        all("unchanged"),
        { ...all("passed"), billing: "failed" },
        {
          shop: "not-finished: no-commit",
          billing: "not-finished: no-commit",
          reports: "not-finished: uncommitted",
        },
        { ...all("passed"), reports: "unreachable" },
        { reports: "passed" },
        all("passed"),
        {
          shop: "passed-tests-changed",
          billing: "passed-tests-changed",
          reports: "passed",
        },
        {
          shop: "passed",
          billing: "not-finished: agent-stuck",
          reports: "not-finished: agent-failed",
        },
        all("passed"),
        { ...all("passed"), shop: "failed" },
      ],
    );
    for (const [what, apps] of results) yield* Effect.logInfo(what, apps);
    // Nothing reached a branch of the person, and no clean copy stayed.
    for (const app of APPS) {
      const folder = machine.folders.get(app)!;
      assert.strictEqual(
        gitIn(folder, "rev-list", "--count", "main").trim(),
        app === "shop" ? "2" : "1",
      );
      assert.notInclude(gitIn(folder, "worktree", "list"), "plan-checks");
    }
  }),
);
