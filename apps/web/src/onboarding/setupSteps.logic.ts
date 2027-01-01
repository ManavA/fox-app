/** Every step of setup, in order. */
export const SETUP_STEPS = ["look", "agents", "try", "work"] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];

export type SetupKeyAction = "main" | "skip" | "next" | "previous";

const TEXT_ENTRY = "textarea, select, [contenteditable='true'], input:not([type='checkbox'])";
const OWN_ENTER = "a, button, summary, textarea, select, input:not([type='radio'])";

/**
 * What a key does in setup. `focused` is the element that has the focus, or null when nothing has.
 * Keys that the focused control uses itself stay with it.
 */
export function setupKeyAction(
  event: Pick<KeyboardEvent, "key" | "repeat" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey">,
  focused: Pick<Element, "closest"> | null,
): SetupKeyAction | null {
  // A held key would run through several steps, and finish setup, before the person lets go.
  if (event.repeat) return null;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return null;
  const inside = (selector: string) => (focused?.closest(selector) ?? null) !== null;
  switch (event.key) {
    case "Enter":
      return inside(OWN_ENTER) ? null : "main";
    case "Escape":
      return inside("textarea, input:not([type='checkbox'], [type='radio'])") ? null : "skip";
    case "ArrowRight":
      return inside(TEXT_ENTRY) ? null : "next";
    case "ArrowLeft":
      return inside(TEXT_ENTRY) ? null : "previous";
    default:
      return null;
  }
}
