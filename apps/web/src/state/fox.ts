import { createEnvironmentRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS } from "@t3tools/contracts/rpc";

import { connectionAtomRuntime } from "../connection/runtime";

export const foxFind = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:fox:find",
  tag: WS_METHODS.foxFind,
});

export const foxChoose = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:fox:choose",
  tag: WS_METHODS.foxChoose,
});

export const foxRead = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:fox:read",
  tag: WS_METHODS.foxRead,
});
