import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { CollisionClash } from "@t3tools/contracts/collisionGuard";
import * as Effect from "effect/Effect";
import type { SwarmStore, WorkerRow } from "./SwarmStore.ts";

export const clashWorkers = (
  store: SwarmStore["Service"],
  environmentId: EnvironmentId,
  clash: CollisionClash,
) =>
  Effect.forEach([...new Set([...clash.left.threadIds, ...clash.right.threadIds])], (id) =>
    store.workerOnThread(environmentId, id),
  );

export function isRaceClash(workers: ReadonlyArray<WorkerRow | undefined>): boolean {
  const first = workers[0];
  return (
    first?.raceTarget != null &&
    workers.every((worker) => worker?.raceTarget != null && worker.swarmId === first.swarmId)
  );
}
