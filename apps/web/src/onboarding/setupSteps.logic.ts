/** Every step of setup, in order. */
export const SETUP_STEPS = [
  "welcome",
  "look",
  "colors",
  "work",
  "agents",
  "phone",
  "ready",
] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];

/** The steps this computer and this connection can use. */
export const applicableSetupSteps = (offers: {
  /** There is something of the person's to bring over. */
  readonly work: boolean;
  readonly phone: boolean;
}): ReadonlyArray<SetupStep> =>
  SETUP_STEPS.filter(
    (step) => (step !== "work" || offers.work) && (step !== "phone" || offers.phone),
  );

/** Where setup continues. A saved step that no longer applies gives way to the next one that does. */
export function resolveSetupStep(
  steps: ReadonlyArray<SetupStep>,
  saved: SetupStep | null,
): SetupStep {
  const from = saved === null ? 0 : SETUP_STEPS.indexOf(saved);
  return steps.find((step) => SETUP_STEPS.indexOf(step) >= from) ?? "welcome";
}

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
