import type { AuthSessionId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { RunStepBranchInput } from "@t3tools/contracts/runSteps";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as RunSteps from "./RunSteps.ts";
import * as StepBranch from "./StepBranch.ts";
import * as StepSearch from "./StepSearch.ts";

export const RUN_STEPS_WS_RPC_TAGS = [
  WS_METHODS.runStepsSubscribe,
  WS_METHODS.runStepsDiff,
  WS_METHODS.runStepsFile,
  WS_METHODS.runStepsBranch,
  WS_METHODS.runStepsSearchStart,
  WS_METHODS.runStepsSearchStop,
  WS_METHODS.runStepsSearchSubscribe,
] as const;

export type RunStepsServices = RunSteps.RunSteps | StepBranch.StepBranch | StepSearch.StepSearch;

export const runStepsHandlers = Effect.fn("runStepsHandlers")(function* (
  environmentId: EnvironmentId,
  sessionId: AuthSessionId,
) {
  const steps = yield* RunSteps.RunSteps;
  const branches = yield* StepBranch.StepBranch;
  const searches = yield* StepSearch.StepSearch;
  const scope: McpInvocationScope = {
    environmentId,
    capabilities: new Set(["orchestration"]),
    issuedAt: 0,
    requestNamespace: `ws:run-steps:${sessionId}`,
    thread: undefined,
    client: undefined,
  };
  return {
    [WS_METHODS.runStepsSubscribe]: steps.subscribe,
    [WS_METHODS.runStepsDiff]: steps.diff,
    [WS_METHODS.runStepsFile]: steps.file,
    [WS_METHODS.runStepsBranch]: (input: RunStepBranchInput) => branches.branch(scope, input),
    [WS_METHODS.runStepsSearchStart]: searches.start,
    [WS_METHODS.runStepsSearchStop]: searches.stop,
    [WS_METHODS.runStepsSearchSubscribe]: searches.watch,
  };
});

/** Everything the steps of a run need beside the recorder. */
export const layerServices = Layer.mergeAll(StepBranch.layer, StepSearch.layer).pipe(
  Layer.provideMerge(RunSteps.layer),
);
