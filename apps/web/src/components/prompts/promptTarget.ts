import type { PromptPlace } from "./promptDialogStore";

export interface PromptTarget {
  readonly place: PromptPlace;
  readonly readText: () => string;
  readonly use: (text: string) => void;
}

let target: PromptTarget | null = null;

/** The message field on screen takes saved prompts from the search field here. */
export function offerPromptTarget(offered: PromptTarget): () => void {
  target = offered;
  return () => {
    if (target === offered) target = null;
  };
}

export const readPromptTarget = () => target;
