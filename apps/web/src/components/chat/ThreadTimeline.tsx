import {
  createRecordedTurnProofSelector,
  type TurnProof,
} from "@t3tools/client-runtime/state/turn-proof";
import { ThreadProofContext, ThreadProofRow, type ProofWorkspace } from "../proof/ThreadProofs";
import type { PlanId, RunId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { type ComponentProps, useLayoutEffect, useState } from "react";
import { useIncrementalTimelineEntries } from "../../hooks/useIncrementalTimelineEntries";
import type { TimelineEntriesInput, TimelineEntry } from "../../session-logic";
import { useThreadNodes, useTimelineVisibleTurnItems } from "../../state/entities";
import {
  peekRememberedThreadTimeline,
  rememberReadyThreadTimeline,
  resolveThreadSwitchTimeline,
  timelineHasEphemeralPreviewUrls,
} from "../ChatView.logic";
import { FileLinkOpenerContext } from "../files/fileLinkOpener";
import { openFileLinkFromChat } from "../files/FilePreviewDialog";
import { MessagesTimeline } from "./MessagesTimeline";

const EMPTY_PROOFS: ReadonlyMap<RunId, TurnProof> = new Map();

/**
 * The timeline with the streamed text. ChatView reads the thread through its quiet
 * atoms, which hold through text deltas; this reads the live turn items, so a
 * reasoning delta re-renders the timeline without re-rendering ChatView. Streamed
 * assistant text reaches only its own row, through useAssistantMessageText.
 */
export function ThreadTimeline({
  threadDetailRef,
  entriesInput,
  draftEntries,
  proofWorkspace,
  activeThreadKey,
  syncing,
  detailLoading,
  composerTaskPlanId,
  ...timelineProps
}: Omit<ComponentProps<typeof MessagesTimeline>, "timelineEntries"> & {
  /** Null until the thread's detail may load; see resolveThreadDetailRef. */
  threadDetailRef: ScopedThreadRef | null;
  /** Without the nodes: every tool call replaces them, so the timeline reads them itself. */
  entriesInput: Omit<TimelineEntriesInput, "visibleTurnItems" | "nodes">;
  /** A local draft's optimistic rows; null for a server thread. */
  draftEntries: ReadonlyArray<TimelineEntry> | null;
  proofWorkspace?: ProofWorkspace | null;
  activeThreadKey: string | null;
  syncing: boolean;
  detailLoading: boolean;
  composerTaskPlanId?: PlanId | undefined;
}) {
  const visibleTurnItems = useTimelineVisibleTurnItems(threadDetailRef);
  const nodes = useThreadNodes(threadDetailRef);
  const remembered = peekRememberedThreadTimeline<ReadonlyArray<TimelineEntry>>(activeThreadKey);
  const serverEntries = useIncrementalTimelineEntries(
    activeThreadKey,
    {
      ...entriesInput,
      nodes,
      visibleTurnItems:
        composerTaskPlanId === undefined
          ? visibleTurnItems
          : visibleTurnItems.filter(
              ({ item }) => item.type !== "todo_list" || item.planId !== composerTaskPlanId,
            ),
    },
    remembered,
  );
  const entries = draftEntries ?? serverEntries;
  const displayedEntries = resolveThreadSwitchTimeline({
    loading: entries.length === 0 && syncing,
    activeThreadKey,
    nextEntries: entries,
    rememberedForActive: remembered,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stores the committed ready timeline in the module-level cache used during thread switches
  useLayoutEffect(() => {
    if (detailLoading || entries.length === 0 || timelineHasEphemeralPreviewUrls(entries)) {
      return;
    }
    rememberReadyThreadTimeline({ threadKey: activeThreadKey, entries });
  }, [activeThreadKey, detailLoading, entries]);
  const [selectProofs] = useState(createRecordedTurnProofSelector);
  const { latestRun, runningRunId, turnDiffSummaries, footer } = timelineProps;
  const proofs: ReadonlyMap<RunId, TurnProof> =
    threadDetailRef === null || detailLoading
      ? EMPTY_PROOFS
      : selectProofs(turnDiffSummaries, visibleTurnItems);
  const currentRunId =
    latestRun?.completedAt != null && runningRunId == null ? latestRun.runId : null;
  const byMessage = new Map(
    [...proofs].flatMap(([runId, proof]) =>
      proof.assistantMessageId === null || runId === runningRunId
        ? []
        : [[proof.assistantMessageId, { runId, proof }] as const],
    ),
  );
  const unanchored =
    threadDetailRef === null
      ? []
      : [...proofs].flatMap(([runId, proof]) =>
          proof.assistantMessageId !== null || runId !== currentRunId
            ? []
            : [
                <ThreadProofRow
                  key={runId}
                  runId={runId}
                  proof={proof}
                  threadRef={threadDetailRef}
                  workspace={proofWorkspace ?? null}
                />,
              ],
        );
  return (
    <FileLinkOpenerContext value={openFileLinkFromChat}>
      <ThreadProofContext
        value={{
          byMessage,
          threadRef: threadDetailRef,
          currentRunId,
          workspace: proofWorkspace ?? null,
          lastChangedRunId:
            turnDiffSummaries.findLast(
              ({ files, repositories }) => files.length > 0 || repositories !== undefined,
            )?.runId ?? null,
        }}
      >
        <MessagesTimeline
          {...timelineProps}
          syncing={syncing}
          timelineEntries={displayedEntries}
          footer={
            unanchored.length === 0 ? (
              footer
            ) : (
              <>
                <div className="chat-content-lane">{unanchored}</div>
                {footer}
              </>
            )
          }
        />
      </ThreadProofContext>
    </FileLinkOpenerContext>
  );
}
