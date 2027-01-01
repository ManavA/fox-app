import { useNavigate } from "@tanstack/react-router";
import { T } from "gt-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useState } from "react";

import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { sampleStatus, useSampleOffered } from "../../state/sample";
import { Button } from "../ui/button";
import { useSampleTour } from "./useSampleTour";

/** In Help and in Settings: the short walkthrough, the rest of Fox, and the end of the sample. */
export function SampleActions({ canRemove = false }: { readonly canRemove?: boolean }) {
  const navigate = useNavigate();
  const environmentId = usePrimaryEnvironmentId();
  const isOffered = useSampleOffered(environmentId);
  return (
    <div className="flex flex-wrap gap-1">
      {environmentId !== null && isOffered ? <ShowTour environmentId={environmentId} /> : null}
      <Button size="sm" variant="outline" onClick={() => void navigate({ to: "/walkthrough" })}>
        <T>See what else Fox can do</T>
      </Button>
      {environmentId !== null && isOffered && canRemove ? (
        <RemoveSample environmentId={environmentId} />
      ) : null}
    </div>
  );
}

function ShowTour({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const { start } = useSampleTour();
  const [isBusy, setIsBusy] = useState(false);
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={isBusy}
      onClick={() => {
        setIsBusy(true);
        void start(environmentId).finally(() => setIsBusy(false));
      }}
    >
      <T>Show the walkthrough</T>
    </Button>
  );
}

function RemoveSample({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const status = useEnvironmentQuery(sampleStatus({ environmentId, input: {} }));
  const { removeSample } = useSampleTour();
  const [isBusy, setIsBusy] = useState(false);
  return status.data?.sample || status.data?.hasPlan ? (
    <Button
      size="sm"
      variant="ghost-muted"
      disabled={isBusy}
      onClick={() => {
        setIsBusy(true);
        void removeSample(environmentId).finally(() => setIsBusy(false));
      }}
    >
      <T>Remove the sample</T>
    </Button>
  ) : null;
}
