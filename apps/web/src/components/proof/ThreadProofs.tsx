import type { MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { TurnProof } from "@t3tools/client-runtime/state/turn-proof";
import { use, createContext } from "react";
import { useGT } from "gt-react";
import { useStableCallback } from "../../hooks/useStableCallback";
import { filesystemEnvironment } from "../../state/filesystem";
import { useEnvironmentQuery } from "../../state/query";
import { useReadyChecks } from "../fox/runReadyChecks";
import { foxTarget, type FoxWorkspace } from "../fox/foxWorkspace";
import { useProofCapture, useProofScreenshot } from "./ProofCapture";
import { Button } from "../ui/button";
import { proofWithGoalChecks } from "@t3tools/client-runtime/state/goals";
import { useThreadGoals } from "../goal/threadGoals";
import { ProofRow } from "./ProofRow";

export type ProofWorkspace = Omit<FoxWorkspace, "visible" | "onInsertText">;

interface ThreadProofRows {
  readonly byMessage: ReadonlyMap<MessageId, { readonly runId: RunId; readonly proof: TurnProof }>;
  readonly threadRef: ScopedThreadRef | null;
  readonly currentRunId: RunId | null;
  readonly workspace: ProofWorkspace | null;
  /** The last turn that changed files; older results are about older files. */
  readonly lastChangedRunId: RunId | null;
}

export const ThreadProofContext = createContext<ThreadProofRows | null>(null);

export function AssistantTurnProof({ messageId }: { readonly messageId: MessageId }) {
  const thread = use(ThreadProofContext);
  const entry = thread?.byMessage.get(messageId);
  if (thread === null || entry === undefined || thread.threadRef === null) return null;
  return (
    <ThreadProofRow
      {...entry}
      threadRef={thread.threadRef}
      superseded={thread.lastChangedRunId !== null && thread.lastChangedRunId !== entry.runId}
      workspace={entry.runId === thread.currentRunId ? thread.workspace : null}
    />
  );
}

export function ThreadProofRow({
  runId,
  proof,
  threadRef,
  workspace,
  superseded = false,
}: {
  readonly superseded?: boolean;
  readonly runId: RunId;
  readonly proof: TurnProof;
  readonly threadRef: ScopedThreadRef;
  readonly workspace: ProofWorkspace | null;
}) {
  const goals = useThreadGoals(threadRef.environmentId, threadRef.threadId);
  const changedSince = superseded || goals.data?.filesChanged === true;
  const query = useEnvironmentQuery(
    workspace === null ? null : filesystemEnvironment.foxReady(foxTarget(workspace, false)),
  );
  const { canRun, state, run } = useReadyChecks(
    workspace,
    query.data,
    query.dataUpdatedAt,
    query.isPending,
    workspace !== null,
    query.refresh,
  );
  const runChecks = useStableCallback(() => {
    void run().catch(() => undefined);
  });
  return (
    <ProofRow
      proof={proofWithGoalChecks(proof, runId, goals.data?.turns ?? [])}
      changedSince={changedSince}
      callers={query.data?.callers}
      preview={
        proof.visual ? (
          <ProofImage threadRef={threadRef} runId={runId} eligible={workspace !== null} />
        ) : undefined
      }
      onRunChecks={canRun && query.data !== null ? runChecks : undefined}
      running={state === "running" || state === "waiting"}
    />
  );
}

function ProofImage({
  threadRef,
  runId,
  eligible,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly runId: RunId;
  readonly eligible: boolean;
}) {
  const gt = useGT();
  const screenshot = useProofScreenshot(threadRef, runId);
  const capture = useProofCapture(threadRef, runId, eligible && screenshot === undefined);
  return screenshot === undefined ? (
    capture === undefined ? null : (
      <Button
        type="button"
        size="xs"
        variant="outline"
        disabled={capture.capturing}
        onClick={() => void capture.capture()}
      >
        {gt`Capture screenshot`}
      </Button>
    )
  ) : (
    <img
      src={screenshot}
      alt={gt`Preview after this turn`}
      className="max-h-72 max-w-full rounded border object-contain"
    />
  );
}
