import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { MessageSquarePlusIcon } from "lucide-react";

import { useThreadShell } from "../../state/entities";
import { savedPromptsOfferedAtom } from "../../state/savedPrompts";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { openPromptDialog } from "./promptDialogStore";

export function SavePromptButton({
  threadRef,
  text,
}: {
  readonly threadRef: ScopedThreadRef | null;
  readonly text: string;
}) {
  const gt = useGT();
  const offered = useAtomValue(savedPromptsOfferedAtom(threadRef?.environmentId ?? null));
  const projectId = useThreadShell(threadRef)?.projectId;
  if (!offered || threadRef === null || !projectId || text.trim() === "") return null;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`Save as prompt`}
          onClick={() =>
            openPromptDialog({
              kind: "save",
              place: { environmentId: threadRef.environmentId, projectId },
              text,
            })
          }
        />
      }
      label={gt`Save as prompt`}
    >
      <MessageSquarePlusIcon className="size-3" />
    </SharedTooltipTrigger>
  );
}
