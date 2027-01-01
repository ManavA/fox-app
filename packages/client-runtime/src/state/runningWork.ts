import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { RunningWorkEntry } from "@t3tools/contracts/desktopBootstrap";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export function createRunningWorkQuery<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:running-work",
    tag: WS_METHODS.serverListRunningWork,
    refreshIntervalMs: 5_000,
    staleTimeMs: 0,
  });
}

export interface RunningWorkHost {
  readonly id: EnvironmentId;
  readonly label: string;
  readonly work: ReadonlyArray<RunningWorkEntry> | null;
  readonly pending: boolean;
  readonly canStopChat: boolean;
  readonly canStopTerminal: boolean;
}

export function canStopWork(host: RunningWorkHost, entry: RunningWorkEntry): boolean {
  switch (entry.kind) {
    case "chat":
      return host.canStopChat;
    case "subagent":
      return host.canStopChat && entry.canStop;
    case "agent":
    case "terminal":
      return host.canStopTerminal;
    case "unknown":
      return false;
  }
}

export function stoppableWork(hosts: ReadonlyArray<RunningWorkHost>) {
  return hosts.flatMap((host) =>
    (host.work ?? []).flatMap((entry) =>
      entry.kind !== "unknown" && canStopWork(host, entry)
        ? [{ environmentId: host.id, entry }]
        : [],
    ),
  );
}
