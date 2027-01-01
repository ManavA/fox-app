import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export function createDecisionEngineEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    status: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:decision-engine:status",
      tag: WS_METHODS.decisionStatus,
      staleTimeMs: 0,
      refreshIntervalMs: 2_000,
    }),
    action: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:decision-engine:action",
      tag: WS_METHODS.decisionAction,
    }),
  };
}
