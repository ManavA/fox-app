import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { part, plural, useGT, useMessages } from "gt-react";
import { ListChecksIcon } from "lucide-react";
import { useRef, useState } from "react";

import { useRightPanelStore } from "../../rightPanelStore";
import { filesystemEnvironment } from "../../state/filesystem";
import { useEnvironmentQuery } from "../../state/query";
import { Button } from "../ui/button";
import { Sheet, SheetDescription, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";

interface CheckCallersPanelProps {
  readonly projectId: ProjectId;
  readonly threadRef: ScopedThreadRef;
}

export function CheckCallersPanel({ projectId, threadRef }: CheckCallersPanelProps) {
  const gt = useGT();
  const messages = useMessages();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const query = useEnvironmentQuery(
    open
      ? filesystemEnvironment.checkCallers({
          environmentId: threadRef.environmentId,
          input: { projectId, threadId: threadRef.threadId },
        })
      : null,
    messages,
  );
  const result = query.data;

  return (
    <>
      <Button
        ref={trigger}
        type="button"
        variant="ghost"
        size="icon-sm"
        title={gt`Check callers`}
        aria-label={gt`Check callers`}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <ListChecksIcon />
      </Button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetPopup finalFocus={trigger}>
          <SheetHeader>
            <SheetTitle>{gt`Check callers`}</SheetTitle>
            <SheetDescription>
              {gt`Find untouched certain callers of symbols changed in this workspace.`}
            </SheetDescription>
          </SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6 text-sm">
            {query.isPending ? (
              <p role="status" className="text-muted-foreground">
                {gt`Checking callers…`}
              </p>
            ) : query.error || result?.status === "error" ? (
              <p role="alert" className="text-destructive-foreground">
                {gt`Could not check callers.`}
              </p>
            ) : result?.status === "unavailable" ? (
              <p role="status">{gt`Fox is unavailable on this environment.`}</p>
            ) : result?.status === "too-old" ? (
              <p role="status">{gt`Update fox to a version that supports read-only diagnostics.`}</p>
            ) : result?.status === "unindexed" ? (
              <p role="status">{gt`This workspace needs its own Fox index.`}</p>
            ) : result?.status === "clean" ? (
              <p role="status">{gt`No untouched certain callers found.`}</p>
            ) : result?.status === "misses" ? (
              <>
                <ul className="divide-y divide-border">
                  {result.callers.map(({ path, line, caller, target }) => (
                    <li key={JSON.stringify([path, line, caller, target])}>
                      <button
                        type="button"
                        className="grid w-full gap-1 rounded-md px-2 py-2 text-start hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
                        onClick={() => {
                          useRightPanelStore.getState().openFile(threadRef, path, line);
                          setOpen(false);
                        }}
                      >
                        <span className="break-all font-medium">
                          {gt`${{ caller }} calls ${{ target }}`}
                        </span>
                        <span className="break-all font-mono text-xs text-muted-foreground">
                          {path}:{line}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
                {result.omitted > 0 && (
                  <p role="status" className="mt-3 text-muted-foreground">
                    {gt`${plural(
                      { count: result.omitted },
                      {
                        one: part`${{ count: result.omitted }} more caller omitted.`,
                        other: part`${{ count: result.omitted }} more callers omitted.`,
                      },
                    )}`}
                  </p>
                )}
              </>
            ) : null}
          </div>
        </SheetPopup>
      </Sheet>
    </>
  );
}
