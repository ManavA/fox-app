import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { CollisionClash } from "@t3tools/contracts/collisionGuard";
import * as Effect from "effect/Effect";
import type { SwarmStore } from "./SwarmStore.ts";

export const clashWorkers = (
  store: SwarmStore["Service"],
  environmentId: EnvironmentId,
  clash: CollisionClash,
) =>
  Effect.forEach([...new Set([...clash.left.threadIds, ...clash.right.threadIds])], (id) =>
    store.workerOnThread(environmentId, id),
  );

export const visibleClash = Effect.fnUntraced(function* (
  store: SwarmStore["Service"],
  environmentId: EnvironmentId,
  clash: CollisionClash,
) {
  const workers = yield* clashWorkers(store, environmentId, clash);
  // Kept changes clash through the lead checkout, where they are applied.
  const racers = new Set(
    workers.flatMap((worker) =>
      worker?.raceTarget != null && worker.threadId !== null ? [worker.threadId] : [],
    ),
  );
  if (racers.size === 0) return clash;
  const left = clash.left.threadIds.filter((id) => !racers.has(id));
  const right = clash.right.threadIds.filter((id) => !racers.has(id));
  return left.length === 0 || right.length === 0
    ? null
    : {
        ...clash,
        left: { ...clash.left, threadIds: left },
        right: { ...clash.right, threadIds: right },
      };
});
