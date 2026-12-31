import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { parseGoalCommand } from "@t3tools/contracts/orchestrationV2";
import { isGoalOver, type GoalAction } from "@t3tools/contracts/goal";
import { useAtomValue } from "@effect/atom-react";
import { useGT, useMessages } from "gt-react";
import { lazy, Suspense, useEffect, useState } from "react";
import { useStableCallback } from "../../hooks/useStableCallback";
import { orchestrationEnvironment } from "../../state/orchestration";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { OPEN_GOAL_PANEL } from "./goalEvents";
import type { GoalSettings } from "./GoalPanel";
import { useGoalsSupported, useThreadGoals } from "./threadGoals";

const GoalPanel = lazy(() => import("./GoalPanel").then((m) => ({ default: m.GoalPanel })));

export function useGoalComposer({
  environmentId,
  projectId,
  threadId,
  isServerThread,
  hasProviderGoal,
  available,
  questionOpen,
  prompt,
  onPromptChange,
  onSend,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null | undefined;
  readonly threadId: ThreadId | null;
  readonly isServerThread: boolean;
  /** A goal that the provider itself keeps; `/goal` still talks to that one. */
  readonly hasProviderGoal: boolean;
  readonly available: boolean;
  /** The agent waits for an answer, so a goal cannot start now. */
  readonly questionOpen: boolean;
  readonly prompt: string;
  readonly onPromptChange: (prompt: string) => void;
  readonly onSend: (goal: GoalSettings, onStarted: () => void) => Promise<void>;
}) {
  const gt = useGT();
  const m = useMessages();
  const [openFor, setOpenFor] = useState<ThreadId | null>(null);
  const supported = useGoalsSupported(environmentId);
  const canStart = useAtomValue(orchestrationEnvironment.goal.start.permissionAtom(environmentId));
  const act = useAtomCommand(orchestrationEnvironment.goal.act, { reportFailure: false });
  const goal = useThreadGoals(environmentId, isServerThread ? threadId : null).data?.goals[0];
  const openGoal = goal !== undefined && !isGoalOver(goal.status) ? goal : null;
  const canShow =
    supported &&
    canStart &&
    available &&
    !hasProviderGoal &&
    openGoal === null &&
    threadId !== null &&
    projectId != null;
  const canOpen = canShow && !questionOpen;
  const isOpen = canShow && openFor === threadId;
  const proposal = useEnvironmentQuery(
    isOpen && projectId != null
      ? orchestrationEnvironment.goal.propose({
          environmentId,
          input: { projectId, ...(isServerThread && threadId !== null ? { threadId } : {}) },
        })
      : null,
  );
  const open = useStableCallback(() => setOpenFor(threadId));
  const openFromEvent = useStableCallback(() => {
    if (canOpen) open();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the command palette opens the panel of the composer on screen
  useEffect(() => {
    window.addEventListener(OPEN_GOAL_PANEL, openFromEvent);
    return () => window.removeEventListener(OPEN_GOAL_PANEL, openFromEvent);
  }, [openFromEvent]);

  /** Takes `/goal` for Fox's own goal. False leaves the message as it is. */
  const intercept = (text: string): boolean => {
    const command = parseGoalCommand({ text });
    if (command === null || !supported || hasProviderGoal) return false;
    if (command.type === "set" || (command.type === "show" && openGoal === null)) {
      if (!canOpen) {
        if (openGoal === null) return false;
        toastManager.add({
          type: "info",
          title: gt`This chat already has a goal`,
          description: gt`Choose Edit on the goal to change it.`,
        });
        return true;
      }
      onPromptChange(command.type === "set" ? command.objective : "");
      open();
      return true;
    }
    if (command.type === "show") {
      onPromptChange("");
      return true;
    }
    if (goal === undefined) return false;
    const type: GoalAction["action"]["type"] =
      command.type !== "clear" ? command.type : openGoal === null ? "dismiss" : "stop";
    onPromptChange("");
    void act({ environmentId, input: { goalId: goal.goalId, action: { type } } }).then((result) => {
      if (result._tag === "Success") return;
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: formatEnvironmentQueryError(result.cause, m),
        }),
      );
    });
    return true;
  };

  return {
    canOpen,
    open,
    intercept,
    panel: isOpen ? (
      <Suspense>
        <GoalPanel
          key={threadId}
          text={prompt}
          onTextChange={onPromptChange}
          proposal={{
            checks: proposal.data?.checks ?? null,
            error: proposal.error,
            retry: proposal.refresh,
          }}
          busy={questionOpen}
          onClose={() => setOpenFor(null)}
          onSubmit={(settings) =>
            void onSend(settings, () =>
              setOpenFor((current) => (current === threadId ? null : current)),
            )
          }
        />
      </Suspense>
    ) : null,
  };
}
