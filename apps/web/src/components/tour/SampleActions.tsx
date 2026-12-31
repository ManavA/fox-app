import { T } from "gt-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useState } from "react";

import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { sampleStatus, useSampleOffered } from "../../state/sample";
import { Button } from "../ui/button";
import { useSampleTour } from "./useSampleTour";

/** In Help: goes on with the sample, or removes it. */
export function SampleActions() {
  const environmentId = usePrimaryEnvironmentId();
  const isOffered = useSampleOffered(environmentId);
  return environmentId !== null && isOffered ? <Actions environmentId={environmentId} /> : null;
}

function Actions({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const status = useEnvironmentQuery(sampleStatus({ environmentId, input: {} }));
  const { start, removeSample } = useSampleTour();
  const [isBusy, setIsBusy] = useState(false);
  const run = (action: Promise<unknown>) => {
    setIsBusy(true);
    void action.finally(() => setIsBusy(false));
  };
  return (
    <div className="flex flex-wrap gap-1">
      <Button
        size="sm"
        variant="secondary"
        disabled={isBusy}
        onClick={() => run(start(environmentId))}
      >
        <T>Try the sample project</T>
      </Button>
      {status.data?.sample ? (
        <Button
          size="sm"
          variant="ghost-muted"
          disabled={isBusy}
          onClick={() => run(removeSample(environmentId))}
        >
          <T>Remove the sample</T>
        </Button>
      ) : null}
    </div>
  );
}
