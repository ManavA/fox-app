import { WS_METHODS } from "@t3tools/contracts/rpc";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcStreamCommand,
} from "@t3tools/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../connection/runtime";

export const agentSessionScan = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:agent-sessions:scan",
  tag: WS_METHODS.agentSessionsScan,
  staleTimeMs: 30_000,
  idleTtlMs: 5 * 60_000,
});

export const agentSessionImport = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:agent-sessions:import",
  tag: WS_METHODS.agentSessionsImport,
});

export const agentSessionPeriodImport = createEnvironmentRpcStreamCommand(connectionAtomRuntime, {
  label: "environment-data:agent-sessions:import-period",
  tag: WS_METHODS.agentSessionsImportPeriod,
});

export const webChatsFind = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:web-chats:find",
  tag: WS_METHODS.webChatsFind,
});

export const webChatsImport = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:web-chats:import",
  tag: WS_METHODS.webChatsImport,
});
