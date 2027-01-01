import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  type PromptQuestions,
  savePromptByAsking,
} from "@t3tools/client-runtime/state/saved-prompt-questions";
import { createSavedPromptsEnvironmentAtoms } from "@t3tools/client-runtime/state/saved-skills";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";

import { connectionAtomRuntime } from "../connection/runtime.ts";
import { m } from "../i18n/messages.ts";
import { chooseOption, confirmAction, prompt, showAlert } from "../ui/uikit.ts";
import { environmentProjects } from "./threads.ts";
import { appAtomRegistry } from "./registry.ts";
import { serverEnvironment } from "./server.ts";

export const savedPromptsEnvironment = createSavedPromptsEnvironmentAtoms(connectionAtomRuntime);

/** An older server keeps no prompts. */
export const offersSavedPrompts = (environmentId: EnvironmentId) =>
  appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId))?.environment.capabilities
    .savedPrompts === true;

export const promptQuestions: PromptQuestions = {
  askText: (question) => prompt({ ...question, initialValue: "" }),
  choose: async (title, options) => {
    const index = await chooseOption(
      title,
      options.map((option) => ({ title: option, selected: false })),
    );
    return index < 0 ? undefined : index;
  },
  confirm: (title, message, actionTitle) => confirmAction({ title, message, actionTitle }),
  tell: (title) => void showAlert(title, ""),
};

export async function saveAsPrompt(
  environmentId: EnvironmentId,
  projectId: ProjectId | null,
  text: string,
): Promise<void> {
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
