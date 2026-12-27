import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { resolveThreadAlertKinds } from "@t3tools/client-runtime/state/thread-alert-kinds";
import { AuthTerminalReadScope } from "@t3tools/contracts/auth";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { TerminalSummary } from "@t3tools/contracts/terminal";
import { formatDuration } from "@t3tools/shared/orchestrationTiming";
import type { AnyRouter } from "@tanstack/react-router";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { getMessages, msg } from "gt-react";
import { SquareTerminalIcon } from "lucide-react";

import { getClientSettings } from "../../hooks/useSettings";
import { focusTerminal, isTerminalOnScreen } from "../../lib/terminalFocus";
import {
  QUICK_TERMINAL_THREAD_ID,
  quickTerminalProjectId,
  showQuickTerminal,
} from "../../quickTerminalStore";
import { useRightPanelStore, selectThreadRightPanelState } from "../../rightPanelStore";
import { environmentSummaries } from "../../state/presentation";
import { environmentSession, sessionHasScope } from "../../state/session";
import { terminalEnvironment } from "../../state/terminal";
import { useTerminalUiStateStore } from "../../terminalUiStateStore";
import {
  hasDesktopNotifications,
  hasNotificationSound,
  playNotificationSound,
} from "../../threadNotifications";
import { revealThreadPopout } from "../../threadPopoutStore";
import { toastManager } from "../ui/toast";
import { finishedCommandTimes, newlyFinished } from "./terminalNotifications.logic";

const readableEnvironmentIdsAtom = Atom.make((get) =>
  get(environmentSummaries.connectedEnvironmentIdsAtom).filter((id) =>
    sessionHasScope(get(environmentSession.sessionStateAtom(id)), AuthTerminalReadScope),
  ),
);

/** Says that a long command ended in a terminal the person is not looking at. */
export function startTerminalNotifications(
  registry: AtomRegistry.AtomRegistry,
  router: AnyRouter,
): () => void {
  const present = async (environmentId: EnvironmentId, terminal: TerminalSummary) => {
    const { finishedCommand, terminalId } = terminal;
    const threadRef = { environmentId, threadId: ThreadId.make(terminal.threadId) };
    if (!finishedCommand || isTerminalOnScreen(threadRef, terminalId)) return;
    const m = await getMessages();
    const { notificationMode, inAppNotificationsEnabled, notificationsOnlyWhenNeeded } =
      getClientSettings();
    const isFailed = finishedCommand.exitCode !== null && finishedCommand.exitCode !== 0;
    const mode =
      isFailed || resolveThreadAlertKinds(notificationsOnlyWhenNeeded).notifyOnCompletion
        ? notificationMode
        : "off";
    if (hasNotificationSound(mode)) {
      void playNotificationSound(isFailed ? "input" : "completion", () =>
        hasNotificationSound(getClientSettings().notificationMode),
      );
    }
    const title = isFailed ? m(msg("Command failed")) : m(msg("Command finished"));
    const body = `${finishedCommand.text ?? terminal.label} · ${formatDuration(finishedCommand.durationMs)}`;
    const open = async () => {
      if (threadRef.threadId === QUICK_TERMINAL_THREAD_ID) {
        await showQuickTerminal(scopeProjectRef(environmentId, quickTerminalProjectId(terminalId)));
        return;
      }
      if (!revealThreadPopout(threadRef)) {
        await router.navigate({ to: "/$environmentId/$threadId", params: threadRef });
      }
      const panel = selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        threadRef,
      ).surfaces.find(
        (surface) => surface.kind === "terminal" && surface.terminalIds.includes(terminalId),
      );
      if (panel) {
        useRightPanelStore.getState().activateTerminal(threadRef, panel.id, terminalId);
      } else {
        useTerminalUiStateStore
          .getState()
          .ensureTerminal(threadRef, terminalId, { open: true, active: true });
      }
      focusTerminal(threadRef, terminalId);
    };
    if (document.visibilityState === "visible" && document.hasFocus()) {
      if (!inAppNotificationsEnabled) return;
      const toastId = toastManager.add({
        type: isFailed ? "error" : "success",
        title,
        description: body,
        data: {
          hideCopyButton: true,
          leadingIcon: (
            <SquareTerminalIcon
              aria-hidden
              className={
                isFailed ? "size-4 text-destructive-foreground" : "size-4 text-success-foreground"
              }
            />
          ),
        },
        actionProps: {
          children: m(msg("Open terminal")),
          onClick: () => {
            toastManager.close(toastId);
            void open();
          },
        },
      });
      return;
    }
    if (
      !hasDesktopNotifications(mode) ||
      typeof Notification === "undefined" ||
      Notification.permission !== "granted"
    )
      return;
    try {
      const notification = new Notification(title, {
        body,
        tag: `terminal-${environmentId}-${terminal.threadId}-${terminalId}`,
        silent: true,
      });
      notification.addEventListener("click", () => {
        notification.close();
        if (threadRef.threadId !== QUICK_TERMINAL_THREAD_ID) {
          window.focus();
          void window.desktopBridge?.revealWindow().catch(() => undefined);
        }
        void open();
      });
    } catch {
      // Some browsers expose Notification but reject desktop presentation.
    }
  };

  const watch = (environmentId: EnvironmentId) => {
    let known: ReadonlyMap<string, number> | undefined;
    return registry.subscribe(
      terminalEnvironment.metadata({ environmentId, input: null }),
      (result) => {
        const terminals = Option.getOrUndefined(AsyncResult.value(result));
        if (terminals === undefined) return;
        for (const terminal of newlyFinished(known, terminals)) {
          void present(environmentId, terminal);
        }
        known = finishedCommandTimes(terminals);
      },
      { immediate: true },
    );
  };

  const subscriptions = new Map<EnvironmentId, () => void>();
  const stop = registry.subscribe(
    readableEnvironmentIdsAtom,
    (ids) => {
      for (const [id, unsubscribe] of subscriptions) {
        if (ids.includes(id)) continue;
        unsubscribe();
        subscriptions.delete(id);
      }
      for (const id of ids) if (!subscriptions.has(id)) subscriptions.set(id, watch(id));
    },
    { immediate: true },
  );
  return () => {
    stop();
    for (const unsubscribe of subscriptions.values()) unsubscribe();
    subscriptions.clear();
  };
}
