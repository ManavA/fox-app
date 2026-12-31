import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import type { RunStepsTarget } from "@t3tools/contracts/runSteps";
import { create } from "zustand";

export interface OpenSteps {
  /** The chat on screen. A fork also shows runs of the chat it came from. */
  readonly threadKey: string;
  readonly environmentId: EnvironmentId;
  readonly target: RunStepsTarget;
  /** Null until a step is chosen; the bar then stands at the last one. */
  readonly itemId: TurnItemId | null;
}

/** The run whose steps are open, in one chat at a time. */
export const useStepsStore = create<{ readonly open: OpenSteps | null }>(() => ({ open: null }));

export const openSteps = (threadRef: ScopedThreadRef, threadId: ThreadId, runId: RunId) =>
  useStepsStore.setState({
    open: {
      threadKey: scopedThreadKey(threadRef),
      environmentId: threadRef.environmentId,
      target: { threadId, runId },
      itemId: null,
    },
  });

export const closeSteps = () => useStepsStore.setState({ open: null });

export const showStep = (itemId: TurnItemId | null) =>
  useStepsStore.setState(({ open }) => ({ open: open === null ? null : { ...open, itemId } }));

/** Opens the newest run's steps, or closes the bar when it is open in this chat. */
export function toggleSteps(
  threadRef: ScopedThreadRef,
  runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "threadId" | "ordinal" | "status">>,
) {
  if (useStepsStore.getState().open?.threadKey === scopedThreadKey(threadRef)) return closeSteps();
  const latest = runs
    .filter((run) => run.status !== "queued" && run.status !== "rolled_back")
    .toSorted((left, right) => right.ordinal - left.ordinal)[0];
  if (latest !== undefined) openSteps(threadRef, latest.threadId, latest.id);
}

export function useOpenSteps(threadRef: ScopedThreadRef | null): OpenSteps | null {
  const threadKey = threadRef === null ? null : scopedThreadKey(threadRef);
  return useStepsStore(({ open }) => (open?.threadKey === threadKey ? open : null));
}

export const useStepsShownIn = (threadRef: ScopedThreadRef | null) =>
  useOpenSteps(threadRef) !== null;
