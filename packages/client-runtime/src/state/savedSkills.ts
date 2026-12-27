import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export function createSavedSkillsEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    list: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:saved-skills:list",
      tag: WS_METHODS.savedSkillsList,
      staleTimeMs: 0,
    }),
    draft: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:saved-skills:draft",
      tag: WS_METHODS.savedSkillsDraft,
    }),
    save: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:saved-skills:save",
      tag: WS_METHODS.savedSkillsSave,
    }),
    remove: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:saved-skills:remove",
      tag: WS_METHODS.savedSkillsRemove,
    }),
  };
}
