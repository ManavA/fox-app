import { workspaceNotificationsMuted } from "../../workspace/workspaceTabPreferences";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { environmentProjects } from "../../state/projects";
import { environmentShell } from "../../state/shell";
import { environmentThreadShells } from "../../state/threads";
import { attentionReasonLabel, terminalAttention } from "../../state/attention.logic";
import { seeTerminalFailure, terminalAttentionKey } from "../../state/attention";
import { useUiStateStore } from "../../uiStateStore";
import { useComposerDraftStore } from "../../composerDraftStore";
import { openAttentionTerminal } from "../../lib/openAttention";
import { AuthTerminalReadScope } from "@t3tools/contracts/auth";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { resolveTerminalSessionLabel } from "@t3tools/shared/terminalLabelsCopy";
import { formatDuration } from "@t3tools/shared/orchestrationTiming";
import type { AnyRouter } from "@tanstack/react-router";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { getMessages, msg, type M } from "gt-react";
import { SquareTerminalIcon } from "lucide-react";

import { getClientSettings } from "../../hooks/useSettings";
import { notificationText } from "../../lib/broadcastNotification";
import { isTerminalOnScreen } from "../../lib/terminalFocus";
import { environmentSummaries } from "../../state/presentation";
import { environmentSession, sessionHasScope } from "../../state/session";
import { terminalEnvironment } from "../../state/terminal";
import { playNotificationSound } from "../../threadNotifications";
import { toastManager } from "../ui/toast";
import { closingTerminalIds } from "./closingTerminals";
import {
  newTerminalAlerts,
  terminalEventTimes,
  type TerminalAlert,
} from "./terminalNotifications.logic";

const readableEnvironmentIdsAtom = Atom.make((get) =>
  get(environmentSummaries.connectedEnvironmentIdsAtom).filter((id) =>
    sessionHasScope(get(environmentSession.sessionStateAtom(id)), AuthTerminalReadScope),
  ),
);

type AlertTone = "success" | "error" | "warning" | "info";

/** What an alert says. Fox's words come first; a program's own text is only ever the body. */
function describeAlert(
  alert: TerminalAlert,
  m: M,
): { readonly tone: AlertTone; readonly title: string; readonly body: string } {
  const label = resolveTerminalSessionLabel(alert.terminal.terminalId, alert.terminal, m);
  if (alert.kind === "command") {
    const { text, exitCode, durationMs } = alert.command;
    const isFailed = exitCode !== null && exitCode !== 0;
    return {
      tone: isFailed ? "error" : "success",
      title: isFailed
        ? attentionReasonLabel("failed", label, m)
        : m(msg`${{ name: label }} finished`),
      body: `${text ?? label} · ${formatDuration(durationMs)}`,
    };
  }
  const { kind, title, text } = alert.notice;
  const said = [title, text].filter((part) => part !== null).join(" · ");
  const body = said || label;
  switch (kind) {
    case "blocked":
      return {
        tone: "warning",
        title: attentionReasonLabel(alert.terminal.programStatus?.kind ?? "question", label, m),
        body,
      };
    case "done":
      return { tone: "success", title: m(msg`${{ terminal: label }} is done`), body };
    case "error":
      return { tone: "error", title: m(msg`${{ terminal: label }} failed`), body };
    case "message":
      return { tone: "info", title: m(msg`Message from ${{ terminal: label }}`), body };
    case "bell":
      return { tone: "info", title: m(msg`Bell from ${{ terminal: label }}`), body };
  }
}

const ICON_CLASS = {
  success: "size-4 text-success-foreground",
  error: "size-4 text-destructive-foreground",
  warning: "size-4 text-warning-foreground",
  info: "size-4 text-info-foreground",
} as const satisfies Record<AlertTone, string>;

/** Says what happened in a terminal the person is not looking at. */
export function startTerminalNotifications(
  registry: AtomRegistry.AtomRegistry,
  router: AnyRouter,
): () => void {
  const present = async (environmentId: EnvironmentId, alert: TerminalAlert) => {
    const { terminal } = alert;
    const { terminalId } = terminal;
    const threadRef = { environmentId, threadId: ThreadId.make(terminal.threadId) };
    const key = threadKey(threadRef);
    if (
      closingTerminalIds(threadRef).includes(terminalId) ||
      useUiStateStore.getState().sidebarExcludedEnvironmentIds.includes(environmentId) ||
      registry.get(environmentThreadShells.hiddenThreadKeysAtom).has(key)
    )
      return;
    const shell = registry.get(environmentShell.stateValueAtom(environmentId));
    const threads = Option.getOrUndefined(shell.snapshot)?.threads;
    const thread = threads?.find(({ id }) => id === threadRef.threadId);
    const muted = () =>
      workspaceNotificationsMuted(threadRef, terminalId, (id) => {
        const lineage = threads?.find((entry) => entry.id === id)?.lineage;
        return lineage?.relationshipToParent === "subagent" ? lineage.parentThreadId : undefined;
      });
    if (muted()) return;
    if (thread?.archivedAt) return;
    const drafts = useComposerDraftStore.getState();
    const draftId = drafts.getDraftIdByRef(threadRef);
    const projectId =
      thread?.projectId ??
      (draftId === null ? undefined : drafts.getDraftSession(draftId)?.projectId);
    const project = registry
      .get(environmentProjects.projectsAtom)
      .find((entry) => entry.environmentId === environmentId && entry.id === projectId);
    if (project?.archivedAt) return;
    const attention = terminalAttention(terminal, 0);
    const markSeen = () => {
      if (attention?.reason === "failed")
        seeTerminalFailure(terminalAttentionKey(threadRef, terminalId), attention.failedAt);
    };
    if (isTerminalOnScreen(threadRef, terminalId)) {
      markSeen();
      return;
    }
    const m = await getMessages();
    const settings = getClientSettings();
    const { tone, title, body: details } = describeAlert(alert, m);
    const body = [project?.title, details].filter(Boolean).join(" · ");
    const preference =
      tone === "success" ? "doneAlert" : tone === "error" ? "failedAlert" : "needsYouAlert";
    const mode = settings[preference];
    if (isTerminalOnScreen(threadRef, terminalId)) {
      markSeen();
      return;
    }
    if (mode === "off" || muted()) return;
    if (mode === "sound") {
      const sound = tone === "success" ? "completion" : tone === "error" ? "failed" : "input";
      void playNotificationSound(
        sound,
        () => !muted() && getClientSettings()[preference] === "sound",
      );
    }
    const open = async () => {
      await openAttentionTerminal(router, threadRef, terminalId, projectId);
      markSeen();
    };
    if (document.visibilityState === "visible" && document.hasFocus()) {
      if (!settings.inAppNotificationsEnabled) return;
      const toastId = toastManager.add({
        type: tone,
        title,
        description: body,
        data: {
          hideCopyButton: true,
          leadingIcon: <SquareTerminalIcon aria-hidden className={ICON_CLASS[tone]} />,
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
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    try {
      const notification = new Notification(notificationText(title), {
        body: notificationText(body),
        tag: `terminal-${environmentId}-${terminal.threadId}-${terminalId}`,
        silent: true,
      });
      notification.addEventListener("click", () => {
        notification.close();
        void open();
      });
    } catch {
      // Some browsers expose Notification but reject desktop presentation.
    }
  };

  const watch = (environmentId: EnvironmentId) => {
    let known: ReturnType<typeof terminalEventTimes> | undefined;
    return registry.subscribe(
      terminalEnvironment.metadata({ environmentId, input: null }),
      (result) => {
        const terminals = Option.getOrUndefined(AsyncResult.value(result));
        if (terminals === undefined) return;
        for (const alert of newTerminalAlerts(known, terminals)) {
          void present(environmentId, alert);
        }
        known = terminalEventTimes(terminals);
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
