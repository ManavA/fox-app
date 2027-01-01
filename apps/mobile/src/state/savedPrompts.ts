import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  type PromptQuestions,
  savePromptByAsking,
} from "@t3tools/client-runtime/state/saved-prompt-questions";
import { createSavedPromptsEnvironmentAtoms } from "@t3tools/client-runtime/state/saved-skills";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { SavedPrompt } from "@t3tools/contracts/savedPrompts";
import { getMessages } from "gt-react-native";

import * as Dialog from "../components/ui/Dialog";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "./atom-registry";
import { environmentProjects } from "./projects";
import { useEnvironmentQuery } from "./query";
import { serverEnvironment } from "./server";

const savedPromptsEnvironment = createSavedPromptsEnvironmentAtoms(connectionAtomRuntime);

const NO_PROMPTS: ReadonlyArray<SavedPrompt> = [];

/** Reads nothing until `enabled`. */
export function useSavedPrompts(
  environmentId: EnvironmentId,
  projectId: ProjectId | null,
  enabled: boolean,
): ReadonlyArray<SavedPrompt> {
  return (
    useEnvironmentQuery(
      enabled ? savedPromptsEnvironment.list({ environmentId, input: { projectId } }) : null,
    ).data ?? NO_PROMPTS
  );
}

/** An older server keeps no prompts. */
export const offersSavedPrompts = (environmentId: EnvironmentId) =>
  appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId))?.environment.capabilities
    .savedPrompts === true;

export const promptQuestions: PromptQuestions = {
  askText: ({ title, message, confirmText }) =>
    new Promise((resolve) => {
      void Dialog.prompt({
        title,
        ...(message === undefined ? {} : { message }),
        initialValue: "",
        confirmText,
        onConfirm: resolve,
        onCancel: () => resolve(undefined),
      });
    }),
  choose: (title, options) =>
    new Promise((resolve) => {
      void Dialog.choose(
        title,
        options.map((text, index) => ({ text, onPress: () => resolve(index) })),
      );
    }),
  confirm: (title, message, confirmText) =>
    new Promise((resolve) => {
      void Dialog.confirm({
        title,
        message,
        confirmText,
        onConfirm: () => resolve(true),
        onCancel: () => resolve(false),
      });
    }),
  tell: (title) => Dialog.alert(title, ""),
};

export async function saveAsPrompt(
  environmentId: EnvironmentId,
  projectId: ProjectId | null,
  text: string,
): Promise<void> {
  const m = await getMessages();
  const project =
    projectId === null
      ? null
      : appAtomRegistry.get(environmentProjects.projectAtom({ environmentId, projectId }));
  await savePromptByAsking(
    { text, projectId, projectTitle: project?.title ?? "" },
    promptQuestions,
    async (input) => {
      const result = await runAtomCommand(
        appAtomRegistry,
        savedPromptsEnvironment.save,
        { environmentId, input },
        { reportFailure: false },
      );
      appAtomRegistry.refresh(
        savedPromptsEnvironment.list({ environmentId, input: { projectId } }),
      );
      return result._tag === "Success" ? result.value : undefined;
    },
    m,
  );
}
