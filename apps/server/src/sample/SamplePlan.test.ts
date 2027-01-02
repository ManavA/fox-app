import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { isWorkflowPlan, type PlanBody } from "@t3tools/contracts/commander";
import { EXAMPLE_AGENT_INSTANCE_ID, PLAN_RUN } from "@t3tools/contracts/sampleProject";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";

import { codex, makeCommanderMachine } from "../../testkit/CommanderFixtures.ts";
import { gitIn } from "../../testkit/RunStepFixtures.ts";
import * as Commander from "../commander/Commander.ts";
import * as PlanStore from "../commander/PlanStore.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as SamplePlan from "./SamplePlan.ts";
import * as SampleProject from "./SampleProject.ts";

const words = {
  title: "Carry new prices into the shop",
  task: "Bring the shop to the new prices.",
};

interface Places {
  readonly home: string;
  readonly prices: string;
  readonly shop: string;
}

const acrossProjects = (body: PlanBody) => {
  if (isWorkflowPlan(body)) throw new Error("Expected an across-projects sample plan.");
  return body;
};

const withPlan = <A, E>(
  body: (
    places: Places,
  ) => Effect.Effect<
    A,
    E,
    | SamplePlan.SamplePlan
    | SampleProject.SampleProject
    | Commander.Commander
    | PlanStore.PlanStore
    | ProjectService.ProjectService
    | FileSystem.FileSystem
    | Scope.Scope
  >,
  change: (
    real: Commander.Commander["Service"],
  ) => Partial<Commander.Commander["Service"]> = () => ({}),
) =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    const machine = yield* makeCommanderMachine({
      library: { "a.txt": "a" },
      apps: {},
      providers: [
        {
          ...codex,
          instanceId: EXAMPLE_AGENT_INSTANCE_ID,
          models: [{ slug: PLAN_RUN, name: "Example", isCustom: false, capabilities: null }],
        },
      ],
    });
    const home = `${machine.home}/person`;
    yield* files.makeDirectory(home);
    const prices = `${home}/projects/fox-sample-prices`;
    const shop = `${home}/projects/fox-sample-shop`;
    yield* body({ home, prices, shop }).pipe(
      Effect.provide(
        SamplePlan.layer.pipe(
          Layer.provide(
            Layer.effect(
              Commander.Commander,
              Effect.map(Commander.Commander, (real) => ({ ...real, ...change(real) })),
            ),
          ),
          Layer.provideMerge(SampleProject.layer),
          Layer.provideMerge(machine.server()),
          Layer.provide(Layer.succeed(HostProcess.HomeDirectory, home)),
        ),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

const removeAll = Effect.gen(function* () {
  const keptFolders = yield* (yield* SamplePlan.SamplePlan).remove;
  yield* (yield* SampleProject.SampleProject).remove;
  return keptFolders;
});
const commitAs = (folder: string, message: string) =>
  gitIn(
    folder,
    "-c",
    "user.name=Ann",
    "-c",
    "user.email=ann@localhost",
    "commit",
    "--quiet",
    "--all",
    "--message",
    message,
  );

it.effect("makes two projects with a plan, changes the prices again, and leaves nothing", () =>
  withPlan(({ home, prices }) =>
    Effect.gen(function* () {
      const files = yield* FileSystem.FileSystem;
      const samples = yield* SamplePlan.SamplePlan;
      const commander = yield* Commander.Commander;
      const { planId } = yield* samples.make(words);
      assert.equal((yield* samples.make(words)).planId, planId);
      const plan = yield* commander.get(planId);
      assert.equal(plan.state, "draft");
      assert.deepEqual(plan.runs, []);
      const count = () => gitIn(prices, "rev-list", "--count", "HEAD").trim();
      assert.equal(count(), "2");
      yield* samples.make({ ...words, change: true });
      yield* samples.make({ ...words, change: true });
      assert.equal(count(), "4");
      assert.deepEqual((yield* commander.get(planId)).runs, []);
      assert.deepEqual(yield* removeAll, []);
      assert.deepEqual(yield* commander.list, []);
      assert.deepEqual(yield* files.readDirectory(home), []);
    }),
  ),
);

it.effect("brings back only what is missing, and keeps the work in the rest", () =>
  withPlan(({ home, prices, shop }) =>
    Effect.gen(function* () {
      const files = yield* FileSystem.FileSystem;
      const samples = yield* SamplePlan.SamplePlan;
      const commander = yield* Commander.Commander;
      const projects = yield* ProjectService.ProjectService;
      const { planId } = yield* samples.make(words);
      const before = acrossProjects((yield* commander.get(planId)).body);
      yield* files.writeFileString(`${shop}/shop.js`, "my shop");
      yield* files.writeFileString(`${prices}/README.md`, "my notes");

      yield* projects.delete({
        commandId: "gone" as never,
        projectId: before.when.project,
        force: true,
      });
      assert.equal((yield* samples.make(words)).planId, planId);
      const after = acrossProjects((yield* commander.get(planId)).body);
      assert.notEqual(after.when.project, before.when.project);
      assert.equal(after.apps[0]!.project, before.apps[0]!.project);
      assert.equal(yield* files.readFileString(`${prices}/README.md`), "my notes");

      yield* files.remove(prices, { recursive: true });
      assert.equal((yield* samples.make(words)).planId, planId);
      assert.equal(gitIn(prices, "rev-list", "--count", "HEAD").trim(), "2");
      assert.equal(
        acrossProjects((yield* commander.get(planId)).body).when.project,
        after.when.project,
      );
      assert.equal(yield* files.readFileString(`${shop}/shop.js`), "my shop");
      assert.sameMembers(yield* files.readDirectory(`${home}/projects`), [
        "fox-sample",
        "fox-sample-prices",
        "fox-sample-shop",
      ]);
    }),
  ),
);

it.effect("goes on with the same projects after a plan could not be made", () => {
  let isFull = true;
  return withPlan(
    ({ home }) =>
      Effect.gen(function* () {
        const files = yield* FileSystem.FileSystem;
        const samples = yield* SamplePlan.SamplePlan;
        const sample = yield* SampleProject.SampleProject;
        assert.isNotTrue((yield* sample.status).hasPlan);
        yield* Effect.flip(samples.make(words));
        yield* Effect.flip(samples.make(words));
        assert.isTrue((yield* sample.status).hasPlan);
        assert.lengthOf(yield* files.readDirectory(`${home}/projects`), 3);
        isFull = false;
        yield* samples.make(words);
        assert.lengthOf(yield* files.readDirectory(`${home}/projects`), 3);
        isFull = true;
        yield* removeAll;
        yield* Effect.flip(samples.make(words));
        yield* removeAll;
        assert.deepEqual(yield* files.readDirectory(home), []);
        assert.isNotTrue((yield* sample.status).hasPlan);
      }),
    (real) => ({
      draft: (input) =>
        real.draft(
          isFull && !isWorkflowPlan(input.body)
            ? { ...input, body: { ...input.body, agent: { ...input.body.agent, model: "gone" } } }
            : input,
        ),
    }),
  );
});

it.effect("keeps what was committed in a copy or is in no commit, with its history", () =>
  withPlan(({ home, shop }) =>
    Effect.gen(function* () {
      const files = yield* FileSystem.FileSystem;
      yield* (yield* SamplePlan.SamplePlan).make(words);
      const copy = (name: string) => {
        const folder = `${home}/${name}`;
        gitIn(shop, "worktree", "add", "--quiet", "-b", name, folder);
        return folder;
      };
      const [clean, committed, open] = [copy("clean"), copy("committed"), copy("open")];
      yield* files.writeFileString(`${committed}/mine.js`, "mine");
      gitIn(committed, "add", "mine.js");
      commitAs(committed, "Mine");
      yield* files.writeFileString(`${open}/open.js`, "open");

      assert.sameMembers([...(yield* removeAll)], [committed, open, shop]);
      assert.isFalse(yield* files.exists(clean));
      assert.deepEqual(yield* files.readDirectory(shop), [".git"]);
      assert.equal(gitIn(committed, "show", "HEAD:mine.js"), "mine");
      assert.equal(gitIn(open, "status", "--porcelain").trim(), "?? open.js");
    }),
  ),
);

it.effect("keeps a branch of the person whose copy is gone", () =>
  withPlan(({ shop }) =>
    Effect.gen(function* () {
      const files = yield* FileSystem.FileSystem;
      yield* (yield* SamplePlan.SamplePlan).make(words);
      gitIn(shop, "switch", "--quiet", "-c", "mine");
      yield* files.writeFileString(`${shop}/mine.js`, "mine");
      gitIn(shop, "add", "mine.js");
      commitAs(shop, "Mine");
      gitIn(shop, "switch", "--quiet", "main");
      assert.deepEqual(yield* removeAll, [shop]);
      assert.equal(gitIn(shop, "show", "mine:mine.js"), "mine");
    }),
  ),
);

it.effect("changes the prices only on main, and only where the person changed nothing", () =>
  withPlan(({ prices }) =>
    Effect.gen(function* () {
      const files = yield* FileSystem.FileSystem;
      const samples = yield* SamplePlan.SamplePlan;
      const change = samples.make({ ...words, change: true });
      yield* samples.make(words);
      const file = `${prices}/prices.js`;
      const before = yield* files.readFileString(file);

      yield* files.writeFileString(file, "my prices");
      assert.equal((yield* Effect.flip(change)).reason, "prices-in-use");
      assert.equal(yield* files.readFileString(file), "my prices");
      yield* files.writeFileString(file, before);

      gitIn(prices, "switch", "--quiet", "-c", "mine");
      assert.equal((yield* Effect.flip(change)).reason, "prices-in-use");
      assert.equal(gitIn(prices, "rev-list", "--count", "HEAD").trim(), "2");
      gitIn(prices, "switch", "--quiet", "main");

      yield* files.writeFileString(`${prices}/own.js`, "own");
      gitIn(prices, "add", "own.js");
      yield* change;
      assert.equal(gitIn(prices, "show", "--name-only", "--format=", "HEAD").trim(), "prices.js");
      assert.equal(gitIn(prices, "status", "--porcelain").trim(), "A  own.js");
    }),
  ),
);

it.effect("does not wait for the other plans after it changed the prices", () =>
  withPlan(
    () =>
      Effect.gen(function* () {
        const samples = yield* SamplePlan.SamplePlan;
        yield* samples.make(words);
        yield* samples.make({ ...words, change: true });
        yield* samples.remove;
      }),
    () => ({ lookAtAll: () => Effect.never }),
  ),
);

it.effect("still knows of the plan when the first sample project was taken off the list", () =>
  withPlan(() =>
    Effect.gen(function* () {
      const samples = yield* SamplePlan.SamplePlan;
      const sample = yield* SampleProject.SampleProject;
      const projects = yield* ProjectService.ProjectService;
      yield* samples.make(words);
      yield* projects.delete({
        commandId: "gone" as never,
        projectId: (yield* sample.status).sample!.projectId,
        force: true,
      });
      assert.deepInclude(yield* sample.status, { sample: null, hasPlan: true });
    }),
  ),
);
