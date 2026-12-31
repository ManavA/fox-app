import { isThreadRunWorking } from "@t3tools/client-runtime/state/thread-inbox";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { useGT } from "gt-react";

import { requestConfirmDialog } from "../../confirmDialog";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { toastManager } from "../ui/toast";

const NAMED = 8;

const LIVE = new Set(["preparing", "queued", "starting", "running", "waiting"]);
// A run that waits for an answer still holds its agent.
const canStop = (thread: EnvironmentThreadShell) =>
  isThreadRunWorking(thread) || LIVE.has(thread.latestRun?.status ?? "");

/** Stops the runs of these chats after a question that names them. */
export function useStopChats() {
  const gt = useGT();
  const interrupt = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  return async (threads: ReadonlyArray<EnvironmentThreadShell>): Promise<void> => {
    const running = threads.filter(canStop);
    if (running.length === 0) {
      toastManager.add({ type: "info", title: gt`No agent is running.` });
      return;
    }
    const names = running.slice(0, NAMED).map(({ title }) => title);
    const confirmed = await requestConfirmDialog(
      [
        running.length === 1
          ? gt`Stop "${{ title: running[0]!.title }}"?`
          : gt`Stop ${{ count: running.length }} chats?`,
        ...(running.length === 1 ? [] : names),
        ...(running.length > NAMED ? [gt`and ${{ count: running.length - NAMED }} more`] : []),
      ].join("\n"),
      { variant: "destructive", confirmLabel: gt`Stop` },
    );
    if (!confirmed) return;
    const results = await Promise.all(
      running.map(({ environmentId, id }) => interrupt({ environmentId, input: { threadId: id } })),
    );
    const failed = running.filter((_, at) => results[at]!._tag === "Failure");
    if (failed.length > 0) {
      toastManager.add({
        type: "error",
        title: gt`Could not stop ${{ names: failed.map(({ title }) => title).join(", ") }}`,
      });
    }
  };
}
