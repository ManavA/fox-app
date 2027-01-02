import { useState } from "react";

const drafts = new Map<string, unknown>();

export const __forgetPageDraftsForTests = () => drafts.clear();

/** State of a form that outlives its page, so that one click can leave the page without losing text. */
export function usePageDraft<Value>(key: string, empty: Value) {
  const [value, setValue] = useState(() => (drafts.has(key) ? (drafts.get(key) as Value) : empty));
  const keep = (change: Value | ((current: Value) => Value)) => {
    const next =
      typeof change === "function"
        ? (change as (current: Value) => Value)(
            drafts.has(key) ? (drafts.get(key) as Value) : empty,
          )
        : change;
    if (next === empty) drafts.delete(key);
    else drafts.set(key, next);
    setValue(() => next);
  };
  return [value, keep] as const;
}
