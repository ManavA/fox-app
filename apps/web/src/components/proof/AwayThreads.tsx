import { toServerClock } from "@t3tools/client-runtime/clock";
import { describeAgentRow } from "../../state/agentList";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  awayThreadCandidate,
  selectAwayThreads,
  type AwayStatus,
} from "@t3tools/client-runtime/state/away-threads";
import { deriveRecordedTurnProofs } from "@t3tools/client-runtime/state/turn-proof";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";
import { useMarkThreadVisited } from "../../hooks/useThreadActions";
import {
  useThreadCheckpointSummaries,
  useTimelineVisibleTurnItems,
  useVisibleThreadShells,
} from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useUiStateStore } from "../../uiStateStore";
import { useFoxActivity } from "./foxActivity";
import { useProofLabels } from "./ProofRow";
import type { Goal } from "@t3tools/contracts/goal";
import { goalState } from "@t3tools/client-runtime/state/goals";
import { useAwayGoals } from "../goal/threadGoals";
import { useGoalLabels } from "../goal/goalLabels";

interface AwayEntry {
  readonly key: string;
  readonly title: string;
  /** The request or the error itself. */
  readonly detail?: string | null | undefined;
  readonly threadRef: ScopedThreadRef;
  readonly status: AwayStatus;
  readonly at: number;
  readonly runId?: RunId | undefined;
  readonly goal?: Goal | undefined;
}

export function AwayThreads({
  onOpen,
}: {
  readonly onOpen?: ((ref: ScopedThreadRef) => void) | undefined;
}) {
  const window = useFoxActivity((state) => state.activity?.window ?? null);
  return window === null ? null : <UnreadAwayThreads window={window} onOpen={onOpen} />;
}

function UnreadAwayThreads({
  window,
  onOpen,
}: {
  readonly window: NonNullable<Parameters<typeof selectAwayThreads>[1]>;
  readonly onOpen: ((ref: ScopedThreadRef) => void) | undefined;
}) {
  const threads = useVisibleThreadShells();
  const localVisits = useUiStateStore((state) => state.threadLastVisitedAtById);
  const [opened, setOpened] = useState<ReadonlyMap<string, number>>(() => new Map());
  const navigate = useNavigate();
  const markVisited = useMarkThreadVisited();
  const goals = useAwayGoals(window);
  const m = useMessages();
  const entries = selectAwayThreads(
    threads.flatMap((thread) => {
      if (thread.archivedAt !== null || thread.deletedAt !== null) return [];
      const threadRef = scopeThreadRef(thread.environmentId, thread.id);
      const key = scopedThreadKey(threadRef);
      return [
        {
          ...awayThreadCandidate(thread, key, localVisits[key]),
          clockOffsetMs: toServerClock(thread.environmentId, 0),
          goal: goals.get(key),
          threadRef,
          title: thread.title,
          detail: describeAgentRow(thread, m),
          runId: thread.latestRun?.runId,
        },
      ];
    }),
    window,
  ).filter(({ key, at }) => (opened.get(key) ?? 0) < at);
  return (
    <AwayThreadsList
      entries={entries}
      onOpen={({ key, threadRef, at }) => {
        setOpened((previous) => new Map(previous).set(key, at));
        markVisited(threadRef, new Date(at).toISOString());
        if (onOpen !== undefined) onOpen(threadRef);
        else
          void navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(threadRef),
          });
      }}
    />
  );
}

export function AwayThreadsList({
  entries,
  onOpen,
}: {
  readonly entries: ReadonlyArray<AwayEntry>;
  readonly onOpen: (entry: AwayEntry) => void;
}) {
  const gt = useGT();
  const goalLabels = useGoalLabels();
  if (entries.length === 0) return null;
  const labels = {
    answer: gt`Needs an answer`,
    ready: gt`Ready to merge`,
    failed: gt`Failed`,
    done: gt`New result`,
  } satisfies Record<AwayStatus, string>;
  return (
    <section
      aria-label={gt`While you were away`}
      className="max-h-48 overflow-y-auto border-b px-2 py-1.5"
    >
      <h2 className="px-2 pb-1 text-xs font-medium text-muted-foreground">
        <T>While you were away</T>
      </h2>
      <ul>
        {entries.map((entry) => {
          const { key, title, detail, status, threadRef, runId, goal } = entry;
          return (
            <li key={key}>
              <button
                type="button"
                className="flex w-full items-baseline gap-2 rounded px-2 py-1 text-start text-xs hover:bg-muted"
                onClick={() => onOpen(entry)}
              >
                <span className="min-w-0 flex-1 truncate text-sm" dir="auto">
                  {title}
                </span>
                {goal === undefined || status === "answer" ? (
                  <span className="max-w-[60%] shrink-0 truncate text-muted-foreground" dir="auto">
                    {(status === "answer" || status === "failed" ? detail : null) ?? labels[status]}
                  </span>
                ) : null}
                {goal !== undefined ? (
                  <span className="min-w-0 shrink truncate text-muted-foreground">
                    {[goalLabels.states[goalState(goal)], goalLabels.proof(goal), goal.missing[0]]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                ) : runId === undefined ? null : (
                  <AwayProof threadRef={threadRef} runId={runId} />
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function AwayProof({
  threadRef,
  runId,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly runId: RunId;
}) {
  const labels = useProofLabels();
  const summaries = useThreadCheckpointSummaries(threadRef);
  const items = useTimelineVisibleTurnItems(threadRef);
  const proof = deriveRecordedTurnProofs(summaries, items, runId).get(runId);
  return proof === undefined ? null : (
    <span className="min-w-0 shrink truncate text-muted-foreground">{labels.result(proof)}</span>
  );
}
