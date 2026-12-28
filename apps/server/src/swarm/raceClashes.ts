import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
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

export function clashThreadIds(
  races: ReadonlyMap<ThreadId, string>,
  left: ReadonlyArray<ThreadId>,
  right: ReadonlyArray<ThreadId>,
) {
  const canClash = (id: ThreadId, others: ReadonlyArray<ThreadId>) => {
    const race = races.get(id);
    return race === undefined || others.some((other) => races.get(other) !== race);
  };
  return {
    left: left.filter((id) => canClash(id, right)),
    right: right.filter((id) => canClash(id, left)),
  };
}

export const visibleClash = Effect.fnUntraced(function* (
  store: SwarmStore["Service"],
  environmentId: EnvironmentId,
  clash: CollisionClash,
) {
  const workers = yield* clashWorkers(store, environmentId, clash);
  const races = new Map(
    workers.flatMap((worker) =>
      worker?.raceTarget != null && worker.threadId !== null
        ? [[worker.threadId, worker.swarmId] as const]
        : [],
    ),
  );
  if (races.size === 0) return clash;
  const { left, right } = clashThreadIds(races, clash.left.threadIds, clash.right.threadIds);
  return left.length === 0 || right.length === 0
    ? null
    : {
        ...clash,
        left: { ...clash.left, threadIds: left },
        right: { ...clash.right, threadIds: right },
      };
});
