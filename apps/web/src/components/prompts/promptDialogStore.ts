import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { SavedPrompt } from "@t3tools/contracts/savedPrompts";
import { promptBlanks } from "@t3tools/shared/promptBlanks";
import { create } from "zustand";

export interface PromptPlace {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
}

export type PromptDialogRequest =
  | { readonly kind: "save"; readonly place: PromptPlace; readonly text: string }
  | { readonly kind: "edit"; readonly place: PromptPlace; readonly prompt: SavedPrompt }
  | {
      readonly kind: "fill";
      readonly prompt: SavedPrompt;
      readonly onFilled: (text: string) => void;
    }
  | {
      readonly kind: "list";
      readonly place: PromptPlace;
      /** What the message field holds, offered to be saved. */
      readonly text: string;
      /** Null where no message field is open. */
      readonly onUse: ((text: string) => void) | null;
    };

export const usePromptDialog = create<{ readonly request: PromptDialogRequest | null }>()(() => ({
  request: null,
}));

export const openPromptDialog = (request: PromptDialogRequest) =>
  usePromptDialog.setState({ request });
export const closePromptDialog = () => usePromptDialog.setState({ request: null });

/** Hands over the prompt's text, after its blanks are filled if it has any. */
export function applyPrompt(prompt: SavedPrompt, onFilled: (text: string) => void) {
  if (promptBlanks(prompt.text).length === 0) onFilled(prompt.text);
  else openPromptDialog({ kind: "fill", prompt, onFilled });
}
