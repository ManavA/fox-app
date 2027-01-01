import { createSavedPromptsEnvironmentAtoms } from "@t3tools/client-runtime/state/saved-skills";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { SavedPrompt } from "@t3tools/contracts/savedPrompts";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironmentQuery } from "./query";
import { serverEnvironment } from "./server";
import { environmentSession, sessionHasScope } from "./session";

export const savedPromptsEnvironment = createSavedPromptsEnvironmentAtoms(connectionAtomRuntime);

const NO_PROMPTS: ReadonlyArray<SavedPrompt> = [];

/** An older server keeps no prompts, and a device that may only watch sends none. */
export const savedPromptsOfferedAtom = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.make(
    (get) =>
      environmentId !== null &&
      get(serverEnvironment.configValueAtom(environmentId))?.environment.capabilities
        .savedPrompts === true &&
      sessionHasScope(
        get(environmentSession.sessionStateAtom(environmentId)),
        AuthOrchestrationOperateScope,
      ),
  ),
);

/** The prompts a chat of this project can use. Reads nothing until `enabled`. */
export function useSavedPrompts(
  environmentId: EnvironmentId | null,
  projectId: ProjectId | null,
  enabled: boolean,
): ReadonlyArray<SavedPrompt> {
  return (
    useEnvironmentQuery(
      enabled && environmentId !== null
        ? savedPromptsEnvironment.list({ environmentId, input: { projectId } })
        : null,
    ).data ?? NO_PROMPTS
  );
}
