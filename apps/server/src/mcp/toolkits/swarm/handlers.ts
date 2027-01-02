import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { Swarm, SwarmWorker } from "@t3tools/contracts/swarm";
import * as Effect from "effect/Effect";

import * as Swarms from "../../../swarm/Swarms.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { SWARM_READ_ACTIONS, SwarmToolkit } from "./tools.ts";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const required = <A>(value: A | undefined, name: string) =>
  value === undefined
    ? Effect.fail(invalid(`This action needs \`${name}\`.`))
    : Effect.succeed(value);
const isRead = (action: string) => (SWARM_READ_ACTIONS as ReadonlyArray<string>).includes(action);

const workerRow = (worker: SwarmWorker, here: SwarmWorker["environmentId"]) => ({
  worker: worker.workerId,
  title: worker.title,
  state: worker.state,
  ...(worker.threadId === null ? {} : { threadId: worker.threadId }),
  ...(worker.taskId === null ? {} : { taskId: worker.taskId }),
  ...(worker.environmentId === here ? {} : { environmentId: worker.environmentId }),
  ...(worker.disconnected === true ? { disconnected: true as const } : {}),
  ...(worker.branch === null ? {} : { branch: worker.branch }),
  ...(worker.reason === null ? {} : { reason: worker.reason }),
  ...(worker.wantedModel === undefined || worker.model === null
    ? {}
    : { model: worker.model, wantedModel: worker.wantedModel }),
  ...(worker.hooksNotRun === undefined ? {} : { hooksNotRun: worker.hooksNotRun }),
  ...(worker.notSigned === undefined ? {} : { notSigned: worker.notSigned }),
  ...(worker.lastLine === null || worker.state !== "working" ? {} : { lastLine: worker.lastLine }),
});

const withoutClashDiffs = ({ clashes: _clashes, ...group }: Swarm) => group;
/** Agents read short rows; the person's clients get the whole group. */
const groupResult = (
  scope: McpInvocationContext.McpInvocationScope,
  swarm: Swarm,
  results: ReadonlyArray<Swarms.WorkerResult> = [],
) => {
  if (scope.thread === undefined)
    return { group: swarm.swarmId, swarms: [withoutClashDiffs(swarm)] };
  return {
    group: swarm.swarmId,
    counts: swarm.counts,
    ...(swarm.waitingFor === null ? {} : { waitingFor: swarm.waitingDetail ?? swarm.waitingFor }),
    ...(swarm.clashes === undefined
      ? {}
      : {
          clashes: swarm.clashes.map(Swarms.swarmClashText),
        }),
    workers: swarm.workers.map((worker) => {
      const result = results.find(({ workerId }) => workerId === worker.workerId);
      return {
        ...workerRow(worker, scope.environmentId),
        ...(result === undefined ? {} : { result: result.text }),
        ...(result?.cut === true ? { resultCut: true as const } : {}),
      };
    }),
  };
};

/** A worker's own turn is its report, so it must not end it while its workers still wait. */
const nextAfterStart = (scope: McpInvocationContext.McpInvocationScope, swarm: Swarm) =>
  scope.thread?.subagent === true && swarm.counts.queued > 0
    ? "You are a worker yourself. Call wait until none of your workers is queued before you end your turn."
    : "Do not poll. Continue other work, or end your turn; results wake you.";

export const layer = McpToolAccess.toLayer(SwarmToolkit, {
  t3_swarm: McpToolAccess.either(
    (input) => isRead(input.action),
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const swarms = yield* Swarms.Swarms;
        if (input.action === "export-branch") {
          const threadId = yield* required(input.threadId, "threadId");
          const base = yield* required(input.base, "base");
          return { bundle: yield* swarms.exportBranch(scope, threadId, base) };
        }
        if (input.action === "capacity") {
          if (scope.client?.linked !== true) {
            return yield* invalid("A paired machine must ask for worker capacity.");
          }
          if (scope.client.access === "read-only") {
            return yield* new OrchestratorMcpFailure({
              code: "capability_denied",
              message: "This machine's link is read-only.",
            });
          }
          const projectId = yield* required(input.projectId, "projectId");
          return {
            capacity: yield* swarms.peerCapacity(scope.client.sessionId, projectId, input.target),
          };
        }
        const listed = yield* swarms.list(scope, input.threadId);
        if (scope.thread === undefined)
          return { ...listed, swarms: listed.swarms.map(withoutClashDiffs) };
        const swarm = listed.swarms.find(
          ({ swarmId }) => input.group === undefined || swarmId === input.group,
        );
        return {
          ...(swarm === undefined ? { workers: [] } : groupResult(scope, swarm)),
          running: listed.running,
          limit: listed.limit,
        };
      }),
    ),
    McpToolAccess.directsWorkers((input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const swarms = yield* Swarms.Swarms;
        switch (input.action) {
          case "start": {
            const tasks = yield* required(input.tasks, "tasks");
            const swarm = yield* swarms.start(scope, {
              leadThreadId: scope.thread?.threadId ?? (yield* required(input.threadId, "threadId")),
              tasks,
              title: input.title,
              startedByUser: scope.thread === undefined && scope.client?.startedByUser === true,
            });
            if (scope.thread === undefined) return groupResult(scope, swarm);
            const missing = tasks.every((task) => task.shared === true)
              ? null
              : yield* swarms.missingInCopies(scope.thread.threadId);
            const next = nextAfterStart(scope, swarm);
            return {
              ...groupResult(scope, swarm),
              next: missing === null ? next : `${missing} ${next}`,
            };
          }
          case "send": {
            const message = yield* required(input.message, "message");
            if (input.worker !== undefined) {
              const worker = yield* swarms.send(scope, { workerId: input.worker, message });
              return { workers: [workerRow(worker, scope.environmentId)] };
            }
            if (scope.thread === undefined) yield* required(input.group, "group");
            const { workers, failures } = yield* swarms.sendAll(scope, {
              swarmId: input.group,
              message,
            });
            return {
              workers: workers.map((worker) => workerRow(worker, scope.environmentId)),
              ...(failures.length === 0 ? {} : { failures }),
            };
          }
          case "read": {
            const { worker, result } = yield* swarms.read(
              scope,
              yield* required(input.worker, "worker"),
            );
            return {
              workers: [
                {
                  ...workerRow(worker, scope.environmentId),
                  ...(result === null ? {} : { result }),
                },
              ],
            };
          }
          case "stop":
            if (scope.thread === undefined && input.worker === undefined) {
              yield* required(input.group, "group");
            }
            return groupResult(
              scope,
              yield* swarms.stop(scope, { workerId: input.worker, swarmId: input.group }),
            );
          default: {
            if (scope.thread === undefined) yield* required(input.group, "group");
            const { swarm, results, timedOut } = yield* swarms.wait(scope, {
              swarmId: input.group,
              until: input.until ?? "any",
            });
            return {
              ...groupResult(scope, swarm, results),
              ...(timedOut ? { timedOut: true as const } : {}),
            };
          }
        }
      }),
    ),
  ),
});
