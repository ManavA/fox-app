import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export function createTaughtTasksEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    state: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:taught-tasks:state",
      tag: WS_METHODS.taughtTasksSubscribe,
    }),
    record: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:taught-tasks:record",
      tag: WS_METHODS.taughtTasksRecord,
    }),
    save: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:taught-tasks:save",
      tag: WS_METHODS.taughtTasksSave,
    }),
    run: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:taught-tasks:run",
      tag: WS_METHODS.taughtTasksRun,
    }),
    answer: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:taught-tasks:answer",
      tag: WS_METHODS.taughtTasksAnswer,
    }),
  };
}
