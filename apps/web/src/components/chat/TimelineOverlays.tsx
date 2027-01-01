import { T, useGT } from "gt-react";
import type { ReactNode } from "react";
import { ChevronDownIcon, PaperclipIcon } from "lucide-react";

import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export function WorkspaceFileDropOverlay() {
  return (
    <div
      className="pointer-events-none absolute inset-2 z-40 flex items-center justify-center rounded-2xl border-2 border-dashed border-primary/60 bg-primary/[0.035]"
      data-chat-workspace-drop-overlay="true"
    >
      <div
        role="status"
        className="flex items-center gap-2 rounded-full border border-primary/25 bg-background/95 px-4 py-2.5 text-sm font-medium text-foreground shadow-lg"
      >
        <PaperclipIcon className="size-4 text-primary" aria-hidden="true" />
        <T>Drop files to attach</T>
      </div>
    </div>
  );
}

export function ScrollToEndButton(props: {
  readonly bottom: number;
  readonly summary: ReactNode;
  readonly onScrollToEnd: () => void;
}) {
  const gt = useGT();
  const label = gt`Scroll to end`;
  return (
    <div
      className="chat-composer-lane pointer-events-none absolute inset-x-0 z-30 select-none"
      style={{ bottom: props.bottom }}
    >
      <div className="chat-content-lane relative">
        <SharedTooltipTrigger
          render={
            <Button
              data-scroll-to-end="true"
              aria-label={label}
              onPointerDown={(event) => event.preventDefault()}
              onClick={props.onScrollToEnd}
              className="pointer-events-auto absolute start-[min(100%+0.25rem,100%+var(--chat-pane-padding,12px)-2.25rem)] bottom-0"
              size="icon-sm-pill"
              variant="outline"
            >
              <ChevronDownIcon aria-hidden="true" className="size-4" />
            </Button>
          }
          label={
            props.summary == null ? (
              label
            ) : (
              <>
                {label} · {props.summary}
              </>
            )
          }
        />
      </div>
    </div>
  );
}
