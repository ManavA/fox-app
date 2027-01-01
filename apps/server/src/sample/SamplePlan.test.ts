import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EXAMPLE_AGENT_INSTANCE_ID, PLAN_RUN } from "@t3tools/contracts/sampleProject";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import { codex, makeCommanderMachine } from "../../testkit/CommanderFixtures.ts";
import { gitIn } from "../../testkit/RunStepFixtures.ts";
import * as Commander from "../commander/Commander.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as SamplePlan from "./SamplePlan.ts";
import * as SampleProject from "./SampleProject.ts";

const words = {
  title: "Carry new prices into the shop",
  task: "Bring the shop to the new prices.",
};

it.effect("makes two projects with a plan, changes the prices again, and leaves nothing", () =>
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
    yield* Effect.gen(function* () {
      const samples = yield* SamplePlan.SamplePlan;
      const sample = yield* SampleProject.SampleProject;
      const commander = yield* Commander.Commander;
      const projects = yield* ProjectService.ProjectService;
      const { planId } = yield* samples.make(words);
      assert.equal((yield* samples.make(words)).planId, planId);
      const plan = yield* commander.get(planId);
      assert.equal(plan.state, "draft");
      assert.deepEqual(plan.runs, []);
      const prices = `${home}/projects/fox-sample-prices`;
      const count = () => gitIn(prices, "rev-list", "--count", "HEAD").trim();
      assert.equal(count(), "2");
      yield* samples.make({ ...words, change: true });
      yield* samples.make({ ...words, change: true });
      assert.equal(count(), "4");
      assert.deepEqual((yield* commander.get(planId)).runs, []);

      yield* projects.delete({
        commandId: "gone" as never,
        projectId: plan.body.when.project,
        force: true,
      });
      const again = yield* samples.make(words);
      assert.notEqual(again.planId, planId);
      assert.deepEqual(
        (yield* commander.list).map((entry) => entry.planId),
        [again.planId],
      );
      yield* samples.remove;
      yield* sample.remove;
      assert.deepEqual(yield* commander.list, []);
      assert.deepEqual(yield* files.readDirectory(home), []);
    }).pipe(
      Effect.provide(
        SamplePlan.layer.pipe(
          Layer.provideMerge(SampleProject.layer),
          Layer.provideMerge(machine.server()),
          Layer.provide(Layer.succeed(HostProcess.HomeDirectory, home)),
        ),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
