import type { SwarmWorker } from "@t3tools/contracts/swarm";

export function swarmProgress<Worker extends Pick<SwarmWorker, "state">>(
  workers: ReadonlyArray<Worker>,
) {
  const current = workers.filter(({ state }) => state === "working" || state === "blocked");
  const queued = workers.filter(({ state }) => state === "queued");
  if (current.length === 0 && queued.length === 0) return null;
  return {
    current,
    next: queued.length === 1 ? queued[0]! : null,
    finished: workers.length - current.length - queued.length,
    total: workers.length,
  };
}
