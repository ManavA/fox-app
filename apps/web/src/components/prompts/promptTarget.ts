import type { PromptPlace } from "./promptDialogStore";

export interface PromptTarget {
  readonly field: HTMLElement | null;
  readonly place: PromptPlace;
  readonly readText: () => string;
  readonly use: (text: string) => void;
}

const targets = new Set<PromptTarget>();
const usedAt = new WeakMap<HTMLElement, number>();
let uses = 0;

/** The message fields on screen take saved prompts from the search field here. */
export function offerPromptTarget(offered: PromptTarget): () => void {
  const { field } = offered;
  const used = () => {
    if (field !== null) usedAt.set(field, (uses += 1));
  };
  if (field?.contains(document.activeElement)) used();
  field?.addEventListener("focusin", used);
  targets.add(offered);
  return () => {
    field?.removeEventListener("focusin", used);
    targets.delete(offered);
  };
}

const lastUse = ({ field }: PromptTarget) => (field === null ? 0 : (usedAt.get(field) ?? 0));

/** The field that had the focus last, else the newest one. */
export const readPromptTarget = (): PromptTarget | null =>
  [...targets].reduce<PromptTarget | null>(
    (best, next) => (best === null || lastUse(next) >= lastUse(best) ? next : best),
    null,
  );
