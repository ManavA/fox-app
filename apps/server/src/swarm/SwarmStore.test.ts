import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { EnvironmentId, NodeId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as Sqlite from "../persistence/Sqlite.ts";
import * as SwarmStore from "./SwarmStore.ts";

it.effect("looks at other computers again once a finished worker there goes on", () =>
  Effect.gen(function* () {
    const store = yield* SwarmStore.SwarmStore;
    const lead = ThreadId.make("lead");
    const worker = "worker";
    yield* store.addSwarm({ swarmId: "swarm", leadThreadId: lead, title: "Group" });
    yield* store.addWorkers([
      {
        workerId: worker,
        swarmId: "swarm",
        parentThreadId: lead,
        depth: 1,
        environmentId: EnvironmentId.make("other-computer"),
        task: { task: "Run tests." } as never,
      },
    ]);
    yield* store.ended(worker, "done", null);
    yield* store.remoteRunning.record(yield* store.remoteRunning.version, Infinity, 0);
    assert.isTrue(yield* store.remoteRunning.isIdle(1));

    yield* store.resumed(worker, NodeId.make("follow-up"));
    assert.deepEqual(
      (yield* store.open).map(({ state }) => state),
      ["running"],
    );
    assert.isFalse(yield* store.remoteRunning.isIdle(1));
  }).pipe(
    Effect.provide(
      SwarmStore.layer.pipe(Layer.provide(Sqlite.layerMemory), Layer.provide(NodeServices.layer)),
    ),
  ),
);
