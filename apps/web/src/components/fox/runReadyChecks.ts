import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  foxTestEvidence,
  foxTestRecheckMs,
  foxTestRunState,
} from "@t3tools/client-runtime/state/fox";
import { READY_TEST_COMMAND } from "@t3tools/client-runtime/state/turn-proof";
import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type { FoxReadyResult } from "@t3tools/contracts/fox";
import { useGT } from "gt-react";
import { useEffect, useRef } from "react";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useFoxPanelStore } from "../../foxPanelStore";
import { useEnvironmentScope } from "../../state/session";
import { useThreadRunningTerminalIds } from "../../state/terminalSessions";
import type { FoxWorkspace } from "./foxWorkspace";

export function useReadyChecks(
  workspace: Pick<FoxWorkspace, "threadRef" | "onRunCommand"> | null,
  ready: FoxReadyResult | null,
  answeredAt: number,
  isPending: boolean,
  visible: boolean,
  refresh: () => void,
) {
  const gt = useGT();
  const threadRef = workspace?.threadRef ?? null;
  const key = threadRef === null ? null : scopedThreadKey(threadRef);
  const canRun = useEnvironmentScope(threadRef?.environmentId ?? null, AuthTerminalOperateScope);
  const request = useFoxPanelStore((state) =>
    key === null ? null : (state.testRequests[key] ?? null),
  );
  const runningTerminalIds = useThreadRunningTerminalIds(
    threadRef ?? { environmentId: null, threadId: null },
  );
  const evidence = ready === null ? null : foxTestEvidence(ready);
  const state =
    evidence === null
      ? "idle"
      : foxTestRunState({
          request,
          evidence,
          runningTerminalIds,
          answeredAt,
          isPending,
        });
  const refreshReady = useStableCallback(refresh);
  const isRunning = state === "running";
  const wasRunning = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads Ready evidence after the user-started test process exits
  useEffect(() => {
    if (wasRunning.current && !isRunning && visible) refreshReady();
    wasRunning.current = isRunning;
  }, [isRunning, visible, refreshReady]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- short test runs can exit between terminal updates
  useEffect(() => {
    if (!visible) return;
    const wait = foxTestRecheckMs({ request, state, now: Date.now(), isPending });
    if (wait === null) return;
    const timer = setTimeout(refreshReady, wait);
    return () => clearTimeout(timer);
  }, [visible, request, state, isPending, refreshReady]);

  const run = async () => {
    if (
      workspace === null ||
      evidence === null ||
      !canRun ||
      state === "waiting" ||
      state === "running"
    )
      return;
    const { threadRef, onRunCommand } = workspace;
    const { setTestRequest } = useFoxPanelStore.getState();
    const sent = { evidence, sentAt: Date.now() };
    setTestRequest(threadRef, { ...sent, terminalId: null });
    try {
      const terminalId = await onRunCommand(
        gt`Fox tests`,
        (ready?.tests.selected ?? 0) > 0 ? READY_TEST_COMMAND : "fox tests --all --run",
      );
      setTestRequest(threadRef, terminalId === null ? null : { ...sent, terminalId });
    } catch (error) {
      setTestRequest(threadRef, null);
      throw error;
    }
  };
  return { canRun, state, run };
}
