import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export function createComputerControlEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    /** Read again while shown, because the user grants permissions in another app. */
    status: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:computer-control:status",
      tag: WS_METHODS.computerControlStatus,
      staleTimeMs: 0,
      refreshIntervalMs: 1_500,
    }),
    requestPermission: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:computer-control:request-permission",
      tag: WS_METHODS.computerControlRequestPermission,
    }),
    stop: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:computer-control:stop",
      tag: WS_METHODS.computerControlStop,
    }),
    /** Answers once the person has, in the desktop app. */
    turnOn: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:computer-control:turn-on",
      tag: WS_METHODS.computerControlTurnOn,
    }),
    test: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:computer-control:test",
      tag: WS_METHODS.computerControlTest,
    }),
    /** Answers once the person has, in the desktop app. */
    turnOnSuperAgent: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:super-agent:turn-on",
      tag: WS_METHODS.superAgentTurnOn,
    }),
    turnOffSuperAgent: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:super-agent:turn-off",
      tag: WS_METHODS.superAgentTurnOff,
    }),
  };
}
