import type * as Cause from "effect/Cause";
import { useGT, useMessages } from "gt-react";
import { InfoIcon, RotateCwIcon } from "lucide-react";
import { bareReason } from "../../lib/bareReason";
import { formatEnvironmentQueryError } from "../../state/query";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export function DiffFileStatus({
  error,
  cause,
  retry,
}: {
  error: boolean;
  /** Missing when an answer came without this file. */
  cause?: Cause.Cause<unknown> | undefined;
  retry: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const failed = cause
    ? gt`Could not load this diff: ${{ reason: bareReason(formatEnvironmentQueryError(cause, m)) }}. Click to retry.`
    : gt`Could not load this diff. Click to retry.`;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          size="icon-micro"
          variant="ghost-muted"
          aria-label={error ? failed : gt`Partial diff preview`}
          onClick={(event) => {
            event.stopPropagation();
            if (error) retry();
          }}
        />
      }
      label={
        error ? failed : gt`This file is too large to show in full. Counts include all changes.`
      }
    >
      {error ? <RotateCwIcon className="size-3" /> : <InfoIcon className="size-3" />}
    </SharedTooltipTrigger>
  );
}
