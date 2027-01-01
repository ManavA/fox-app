import { useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { MemoryError } from "@t3tools/contracts/memory";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";

import { connectionAtomRuntime } from "../connection/runtime";
import { serverEnvironment } from "./server";
import { useEnvironmentScope } from "./session";

export const memoryList = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:memory:list",
  tag: WS_METHODS.memoryList,
  staleTimeMs: 0,
});

export const memoryChange = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:memory:change",
  tag: WS_METHODS.memoryChange,
});

/** Only a person who may manage this computer reads and changes its notes. */
export function useMemoryOffered(environmentId: EnvironmentId | null): boolean {
  const known = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.memoryNotes === true,
  );
  return useEnvironmentScope(environmentId, AuthAccessWriteScope) && known;
}

const REASONS = {
  missing: msg("FoxDB is not installed on this computer."),
  "too-old": msg("Memory needs a newer FoxDB on this computer."),
  "not-a-person": msg("Only a person can change the memory."),
  agent: msg("FoxDB refused, because an agent started Fox."),
  private: msg("FoxDB does not keep passwords or keys."),
  off: msg("Memory is off for this project."),
  "not-found": msg("This note is gone."),
  failed: msg("FoxDB could not do this."),
} as const satisfies Record<MemoryError["reason"], unknown>;

const isMemoryError = Schema.is(MemoryError);

export const memoryProblem = (error: unknown) =>
  REASONS[isMemoryError(error) ? error.reason : "failed"];

/** Whether installing or updating fox-db helps. */
export const foxdbIsMissing = (error: unknown) =>
  isMemoryError(error) && (error.reason === "missing" || error.reason === "too-old");
