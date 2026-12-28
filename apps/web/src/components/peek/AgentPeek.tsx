import { useAtomValue } from "@effect/atom-react";
import { approvalTextParts } from "@t3tools/client-runtime/state/thread-requests";
import { childThreadApprovalsAtom, environmentThreadDetails } from "../../state/threads";
import { AgentActivityLine, useActivityLinesSupported } from "../AgentActivityLine";
import { agentWorkingSince } from "../../state/agentList";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { textDirection } from "~/textDirection";
import { useNavigate } from "@tanstack/react-router";
import { msg, T, useGT, useMessages } from "gt-react";
import { lazy, Suspense, useEffect, useRef } from "react";

import { useAgentPeekStore } from "../../agentPeekStore";
import { useThreadRouteTarget } from "../../hooks/useThreadRouteTarget";
import { describeAgentRow, readNextAgentNeedingYou } from "../../state/agentList";
import { useQuietThreadShell } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import { Sheet, SheetPopup, SheetTitle } from "../ui/sheet";

const ThreadPane = lazy(async () => ({
  default: (await import("../workflows/WorkflowThreadPane")).ConnectedWorkflowThreadPane,
}));

/** One agent's live chat over the present page, to read, approve or answer and then go back. */
export function AgentPeek() {
  const threadRef = useAgentPeekStore((state) => state.threadRef);
  const close = useAgentPeekStore((state) => state.close);
  const route = useThreadRouteTarget();
  const popupRef = useRef<HTMLDivElement>(null);
  const key = threadRef === null ? null : scopedThreadKey(threadRef);
  // The page already shows this thread, for example after Open.
  const onPage = route?.kind === "server" && scopedThreadKey(route.threadRef) === key;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- links inside the peek and history can open its thread as the page, and the peek must not come back when that page is left
  useEffect(() => {
    if (onPage) close();
  }, [close, onPage]);
  return (
    <Sheet
      open={threadRef !== null && !onPage}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <SheetPopup
        ref={popupRef}
        initialFocus={popupRef}
        side="right"
        layer="dialog"
        className="sm:max-w-2xl"
        data-testid="agent-peek"
      >
        {threadRef === null ? null : <PeekedThread key={key} threadRef={threadRef} />}
      </SheetPopup>
    </Sheet>
  );
}

function PeekedThread({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const peek = useAgentPeekStore((state) => state.peek);
  const close = useAgentPeekStore((state) => state.close);
  const shell = useQuietThreadShell(threadRef);
  const title = shell?.title ?? gt`Thread`;
  const detail = shell === null ? null : describeAgentRow(shell, m);
  const workingSince = shell === null ? null : agentWorkingSince(shell);
  const activityLinesSupported = useActivityLinesSupported(threadRef.environmentId);
  return (
    <>
      <div className="flex h-12 shrink-0 items-center gap-2 border-b ps-4 pe-12">
        <SheetTitle className="sr-only">{title}</SheetTitle>
        <span aria-hidden className="truncate text-sm font-semibold" dir={textDirection(title)}>
          {title}
        </span>
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">
          {detail ??
            (workingSince !== null && activityLinesSupported ? (
              <AgentActivityLine
                threadRef={threadRef}
                since={workingSince}
                className="block text-muted-foreground"
              />
            ) : null)}
        </span>
        <Button
          size="xs"
          variant="ghost"
          onClick={() => {
            const next = readNextAgentNeedingYou(threadRef);
            if (next === null) close();
            else peek(next);
          }}
        >
          {gt({ context: "button: go to the next agent" })`Next`}
        </Button>
        <Button
          size="xs"
          variant="outline"
          onClick={() => {
            close();
            void navigate({
              to: "/$environmentId/$threadId",
              params: buildThreadRouteParams(threadRef),
            });
          }}
        >
          {gt({ context: "verb, opens the thread as a page" })`Open`}
        </Button>
      </div>
      <AgentPeekConversation threadRef={threadRef} />
    </>
  );
}

export function AgentPeekConversation({
  threadRef,
  onReviewApproval,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly onReviewApproval?: () => void;
}) {
  return (
    <Suspense
      fallback={
        <p role="status" className="p-3 text-xs text-muted-foreground">
          <T>Loading the thread…</T>
        </p>
      }
    >
      {onReviewApproval ? (
        <PanelConversation threadRef={threadRef} openThread={onReviewApproval} />
      ) : (
        <ThreadPane threadRef={threadRef} />
      )}
    </Suspense>
  );
}

function PanelConversation({
  threadRef,
  openThread,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly openThread: () => void;
}) {
  const m = useMessages();
  const pending = useAtomValue(environmentThreadDetails.pendingRequestsAtom(threadRef));
  const children = useAtomValue(childThreadApprovalsAtom(threadRef));
  const needsReview = [
    ...(pending?.approvals ?? []),
    ...children.map(({ approval }) => approval),
  ].some(({ detail }) => detail && approvalTextParts(detail).hiddenLength > 0);
  return needsReview ? (
    <div className="p-3">
      <Button size="sm" variant="outline" onClick={openThread}>
        {m(msg("Open thread"))}
      </Button>
    </div>
  ) : (
    <ThreadPane threadRef={threadRef} />
  );
}
