import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { BookmarkPlusIcon } from "lucide-react";

import { useThreadShell } from "../../state/entities";
import { useMemoryOffered } from "../../state/memory";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { askToRemember } from "./rememberStore";

export function RememberButton({
  threadRef,
  text,
}: {
  readonly threadRef: ScopedThreadRef | null;
  readonly text: string;
}) {
  const gt = useGT();
  const offered = useMemoryOffered(threadRef?.environmentId ?? null);
  const projectId = useThreadShell(threadRef)?.projectId;
  if (!offered || threadRef === null || !projectId || text.trim() === "") return null;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`Remember this`}
          onClick={() => askToRemember({ environmentId: threadRef.environmentId, projectId }, text)}
        />
      }
      label={gt`Remember this`}
    >
      <BookmarkPlusIcon className="size-3" />
    </SharedTooltipTrigger>
  );
}
