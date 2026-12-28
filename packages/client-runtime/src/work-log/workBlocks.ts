import type { ChatDetail } from "@t3tools/contracts/settings";

export function visibleWorkBlockSteps<Step>(
  steps: ReadonlyArray<Step>,
  options: { detail: ChatDetail; running: boolean; toggled: boolean },
  hasFailed: (step: Step) => boolean,
): ReadonlyArray<Step> {
  if (options.running) return steps;
  const startsOpen =
    options.detail === "everything" || (options.detail === "normal" && steps.length <= 5);
  if (startsOpen !== options.toggled) return steps;
  const tail = options.detail === "normal" && !options.toggled ? 2 : 0;
  return steps.filter((step, index) => index >= steps.length - tail || hasFailed(step));
}
