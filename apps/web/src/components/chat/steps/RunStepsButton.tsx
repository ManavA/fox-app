import type { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { SlidersHorizontalIcon } from "lucide-react";

import { useServerConfigs } from "../../../state/entities";
import { Button } from "../../ui/button";
import { SharedTooltipTrigger } from "../../ui/shared-tooltip";
import { closeSteps, openSteps, useOpenSteps } from "./stepsStore";

export const useSupportsRunSteps = (environmentId: EnvironmentId) =>
  useServerConfigs().get(environmentId)?.environment.capabilities.runSteps === true;

/** Among a reply's actions, which show on hover. */
export function RunStepsButton({
  environmentId,
  threadId,
  threadRef,
  runId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly threadRef: ScopedThreadRef | null;
  readonly runId: RunId;
}) {
  const gt = useGT();
  const supported = useSupportsRunSteps(environmentId);
  const pressed = useOpenSteps(threadRef)?.target.runId === runId;
  if (!supported || threadRef === null) return null;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          data-tour="steps"
          size="xs"
          variant="ghost"
          aria-pressed={pressed}
          aria-label={gt`Go through the steps`}
          onClick={() => (pressed ? closeSteps() : openSteps(threadRef, threadId, runId))}
        />
      }
      label={gt`Go through the steps`}
    >
      <SlidersHorizontalIcon className="size-3" />
    </SharedTooltipTrigger>
  );
}
