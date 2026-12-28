import { nativeTerminalsNeedingAttention } from "@t3tools/client-runtime/state/terminal";
import { useComposerDraftStore } from "../../composerDraftStore";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { AuthTerminalReadScope } from "@t3tools/contracts/auth";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  resolveTerminalSessionLabel,
  terminalProgramStatusLabel,
} from "@t3tools/shared/terminalLabelsCopy";
import { formatDuration } from "@t3tools/shared/orchestrationTiming";
import type { AnyRouter } from "@tanstack/react-router";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { getMessages, msg, type M } from "gt-react";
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
import { playNotificationSound } from "../../threadNotifications";
import { revealThreadPopout } from "../../threadPopoutStore";
import { hasWorkspacePanel } from "../../workspaceLayoutStore";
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

export const nativeTerminalAttentionCountAtom = Atom.make((get) =>
  get(readableEnvironmentIdsAtom).reduce((count, environmentId) => {
    const result = get(terminalEnvironment.metadata({ environmentId, input: null }));
    return count + nativeTerminalsNeedingAttention(AsyncResult.getOrElse(result, () => []));
  }, 0),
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
      title: isFailed ? m(msg("Command failed")) : m(msg("Command finished")),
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
        title: m(
          msg`${{ terminal: label }}: ${{
            status: terminalProgramStatusLabel(
              {
                state: "blocked",
                kind: alert.terminal.programStatus?.kind ?? null,
                progress: null,
              },
              m,
            ),
          }}`,
        ),
        body,
      };
    case "done":
      return { tone: "success", title: m(msg`${{ terminal: label }} is done`), body };
    case "error":
      return { tone: "error", title: m(msg`${{ terminal: label }} failed`), body };
    case "message":
      return { tone: "info", title: m(msg`Message from ${{ terminal: label }}`), body };
    case "bell":
      return { tone: "info", title: m(msg("Terminal bell")), body };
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
    if (closingTerminalIds(threadRef).includes(terminalId)) return;
    if (isTerminalOnScreen(threadRef, terminalId)) return;
    const m = await getMessages();
    const settings = getClientSettings();
    const { tone, title, body } = describeAlert(alert, m);
    const preference =
      tone === "success" ? "doneAlert" : tone === "error" ? "failedAlert" : "needsYouAlert";
    const mode = settings[preference];
    if (mode === "off" || isTerminalOnScreen(threadRef, terminalId)) return;
    if (mode === "sound") {
      const sound = tone === "success" ? "completion" : tone === "error" ? "failed" : "input";
      void playNotificationSound(sound, () => getClientSettings()[preference] === "sound");
    }
    const open = async () => {
      if (threadRef.threadId === QUICK_TERMINAL_THREAD_ID) {
        await showQuickTerminal(scopeProjectRef(environmentId, quickTerminalProjectId(terminalId)));
        return;
      }
      if (!revealThreadPopout(threadRef)) {
        const drafts = useComposerDraftStore.getState();
        const draftId = drafts.getDraftIdByRef(threadRef);
        const draft = draftId === null ? null : drafts.getDraftSession(draftId);
        if (draftId !== null && draft && draft.promotedTo == null) {
          await router.navigate({ to: "/draft/$draftId", params: { draftId } });
        } else {
          await router.navigate({ to: "/$environmentId/$threadId", params: threadRef });
        }
      }
      const panel = selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        threadRef,
      ).surfaces.find(
        (surface) => surface.kind === "terminal" && surface.terminalIds.includes(terminalId),
      );
      const panels = useRightPanelStore.getState();
      if (panel) {
        panels.activateTerminal(threadRef, panel.id, terminalId);
        if (hasWorkspacePanel(threadRef)) panels.activateSurface(threadRef, panel.id);
      } else if (hasWorkspacePanel(threadRef)) {
        panels.openTerminal(threadRef, terminalId);
      } else {
        useTerminalUiStateStore
          .getState()
          .ensureTerminal(threadRef, terminalId, { open: true, active: true });
      }
      focusTerminal(threadRef, terminalId);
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
