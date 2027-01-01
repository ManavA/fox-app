import { useGT } from "gt-react";
import { XIcon } from "lucide-react";
import { useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useSampleOffered } from "../../state/sample";
import { Button } from "../ui/button";
import { useSample, useTourOffer } from "./tourStore";
import { useSampleTour } from "./useSampleTour";

/** One quiet line for a person who used Fox before the sample existed. */
export function SampleOffer() {
  const gt = useGT();
  const environmentId = usePrimaryEnvironmentId();
  const isOffered = useSampleOffered(environmentId);
  const setupDone = useClientSettings((settings) => settings.onboardingCompletedAt !== null);
  const [isNew, dismiss] = useTourOffer();
  const [isBusy, setIsBusy] = useState(false);
  const sample = useSample();
  const { start } = useSampleTour();
  if (environmentId === null || !isOffered || !setupDone || !isNew || sample !== null) return null;
  return (
    <div className="flex items-center">
      <Button
        size="xs"
        variant="ghost-muted"
        className="min-w-0 flex-1 justify-start"
        disabled={isBusy}
        onClick={() => {
          setIsBusy(true);
          void start(environmentId).finally(() => setIsBusy(false));
        }}
      >
        <span className="truncate">{gt`New: try the sample project`}</span>
      </Button>
      <Button size="icon-xs" variant="ghost-muted" aria-label={gt`Dismiss`} onClick={dismiss}>
        <XIcon />
      </Button>
    </div>
  );
}
