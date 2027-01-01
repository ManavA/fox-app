import { useAtomSet } from "@effect/atom-react";
import {
  bulkQuestion,
  canStopThread,
  continuableThreads,
  continueThreads,
  type StoppedRun,
  stopThreads,
} from "@t3tools/client-runtime/state/stopped-work";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import * as Atom from "effect/reactivity/Atom";
import { useGT, useMessages } from "gt-react";

import { requestConfirmDialog } from "../../confirmDialog";
import { randomUUID } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { toastManager } from "../ui/toast";

/** The runs this window stopped, until they are continued. */
const stoppedRunsAtom = Atom.make<ReadonlyArray<StoppedRun>>([]).pipe(Atom.keepAlive);

/** The chats that "Continue everything that I stopped" would continue now. */
export const stoppedChatsAtom = Atom.make((get) =>
  continuableThreads(get(stoppedRunsAtom), get(environmentThreadShells.threadShellsAtom)),
);

/** Stops the runs of these chats after a question that names them. */
export function useStopChats() {
  const gt = useGT();
  const m = useMessages();
  const setStopped = useAtomSet(stoppedRunsAtom);
  const interrupt = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  return async (threads: ReadonlyArray<EnvironmentThreadShell>): Promise<void> => {
    const running = threads.filter(canStopThread);
    if (running.length === 0) {
      toastManager.add({ type: "info", title: gt`No agent is running.` });
      return;
    }
    const { title, names } = bulkQuestion("stop", running, m);
    const confirmed = await requestConfirmDialog([title, ...names].join("\n"), {
      variant: "destructive",
      confirmLabel: gt`Stop`,
    });
    if (!confirmed) return;
    const { stopped, failed } = await stopThreads(running, interrupt, () =>
      appAtomRegistry.get(environmentThreadShells.threadShellsAtom),
    );
    setStopped((before) => [...before, ...stopped]);
    if (failed.length > 0) {
      toastManager.add({
        type: "error",
        title: gt`Could not stop ${{ names: failed.map((thread) => thread.title).join(", ") }}`,
      });
    }
  };
}

/** Continues every chat this window stopped, after a question with their number. */
export function useContinueStopped() {
  const gt = useGT();
  const m = useMessages();
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const resumeQueue = useOrchestrationCommand(threadEnvironment.resumeThreadQueue, {
    reportFailure: false,
  });
  return async (): Promise<void> => {
    const threads = appAtomRegistry.get(stoppedChatsAtom);
    if (threads.length === 0) {
      toastManager.add({ type: "info", title: gt`You stopped no chat that can continue.` });
      return;
    }
    const { title, names } = bulkQuestion("continue", threads, m);
    const confirmed = await requestConfirmDialog([title, ...names].join("\n"), {
      confirmLabel: gt`Continue`,
    });
    if (!confirmed) return;
    const { failed } = await continueThreads(threads, {
      newId: randomUUID,
      startTurn,
      resumeQueue,
    });
    if (failed.length > 0) {
      toastManager.add({
        type: "error",
        title: gt`Could not continue ${{ names: failed.map((thread) => thread.title).join(", ") }}`,
      });
    }
  };
}
