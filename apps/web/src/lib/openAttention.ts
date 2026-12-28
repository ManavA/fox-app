import { useComposerDraftStore } from "../composerDraftStore";
import { scopedThreadKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { useRightPanelStore, selectThreadRightPanelState } from "../rightPanelStore";
import { useTerminalUiStateStore } from "../terminalUiStateStore";
import { revealThreadPopout, useThreadPopoutStore } from "../threadPopoutStore";
import { hasWorkspacePanel } from "../workspaceLayoutStore";
import {
  QUICK_TERMINAL_THREAD_ID,
  quickTerminalProjectId,
  showQuickTerminal,
} from "../quickTerminalStore";
import type { AnyRouter } from "@tanstack/react-router";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { readNativeTerminalId } from "@t3tools/contracts/terminal";
import { focusTerminalOnNavigation } from "./terminalFocus";
import {
  findWorkspaceTab,
  openWorkspaceTab,
  openWorkspaceTerminalTab,
  reopenWorkspaceTab,
} from "../workspace/workspaceLayout";
import { workspaceLayoutStore } from "../workspaceLayoutStore";
import { getClientSettings } from "../hooks/useSettings";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { resolveThreadOpenRoute } from "./sideChatPane";
import type { AttentionItem } from "../state/attention";
import { seeTerminalFailure } from "../state/attention";

export async function openAttentionItem(router: AnyRouter, item: AttentionItem) {
  if (item.kind === "terminal") {
    await openAttentionTerminal(router, item.ref, item.terminal.terminalId, item.projectId);
    if (item.failedAt !== undefined) seeTerminalFailure(item.key, item.failedAt);
    return;
  }
  await openAttentionChat(router, item.ref, item.thread);
}

export async function openAttentionChat(
  router: AnyRouter,
  ref: ScopedThreadRef,
  thread: EnvironmentThreadShell,
) {
  const key = scopedThreadKey(ref);
  const pending =
    thread.hasPendingApprovals ||
    thread.hasPendingUserInput ||
    thread.pendingSubagentRequest != null ||
    thread.pendingBackgroundTasks.some((task) => task.needsUserAction);
  const popout = useThreadPopoutStore.getState().popouts.find((entry) => entry.key === key);
  if (popout && revealThreadPopout(ref)) {
    if (pending) focusChatAttention(popout.window, key);
    return;
  }
  revealMainWindow();
  await router.navigate({
    to: "/$environmentId/$threadId",
    params: resolveThreadOpenRoute(ref, thread, false),
  });
  if (pending) focusChatAttention(window, key);
}

function revealMainWindow() {
  window.focus();
  void window.desktopBridge?.revealWindow?.().catch(() => undefined);
}

let cancelChatAttentionFocus: (() => void) | undefined;
function focusChatAttention(view: Window, key: string) {
  cancelChatAttentionFocus?.();
  if (view.closed) return;
  const document = view.document;
  const rootSelector = `[data-chat-thread-key="${CSS.escape(key)}"]`;
  const focus = () => {
    const root = document.querySelector(rootSelector);
    const prompt = root?.querySelector<HTMLElement>(
      '[data-pending-user-input-toggle], [data-v2-item-type="approval_request"] button:not([disabled]), [data-mcp-sign-in]',
    );
    if (!prompt?.checkVisibility()) return false;
    prompt.focus();
    prompt.scrollIntoView({ block: "nearest" });
    return true;
  };
  if (focus()) return;
  const observer = new MutationObserver(() => {
    if (focus()) cancel();
  });
  const cancel = () => {
    observer.disconnect();
    view.clearTimeout(timeout);
    cancelChatAttentionFocus = undefined;
  };
  const timeout = view.setTimeout(cancel, 2_000);
  cancelChatAttentionFocus = cancel;
  observer.observe(document.body, { childList: true, subtree: true });
}

export async function openAttentionTerminal(
  router: AnyRouter,
  threadRef: ScopedThreadRef,
  terminalId: string,
  projectId?: ProjectId,
) {
  if (threadRef.threadId === QUICK_TERMINAL_THREAD_ID) {
    await showQuickTerminal(
      scopeProjectRef(threadRef.environmentId, quickTerminalProjectId(terminalId)),
    );
    return;
  }
  const poppedOut = revealThreadPopout(threadRef);
  if (!poppedOut) {
    revealMainWindow();
    const drafts = useComposerDraftStore.getState();
    const draftId = drafts.getDraftIdByRef(threadRef);
    const draft = draftId === null ? null : drafts.getDraftSession(draftId);
    const targetProjectId = draft?.projectId ?? projectId;
    if (
      getClientSettings().windowLayout === "tabs" &&
      readNativeTerminalId(terminalId) !== null &&
      targetProjectId !== undefined
    ) {
      const project = scopeProjectRef(threadRef.environmentId, targetProjectId);
      workspaceLayoutStore.getState().initialize([]);
      workspaceLayoutStore.getState().updateLayout((layout) => {
        const key = scopedThreadKey(threadRef);
        const previous = layout.closedTab?.tab;
        const restored =
          previous?.id === key && previous.terminalTabId === terminalId
            ? reopenWorkspaceTab(layout)
            : layout;
        const current = findWorkspaceTab(restored, project, key);
        return current?.terminalTabId === terminalId
          ? openWorkspaceTab(restored, project, threadRef, draftId ?? undefined)
          : openWorkspaceTerminalTab(
              restored,
              project,
              threadRef,
              terminalId,
              draftId ?? undefined,
            );
      });
    }
    focusTerminalOnNavigation(threadRef, terminalId);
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
    panels.activateSurface(threadRef, panel.id);
  } else if (hasWorkspacePanel(threadRef)) {
    panels.openTerminal(threadRef, terminalId);
  } else {
    useTerminalUiStateStore
      .getState()
      .ensureTerminal(threadRef, terminalId, { open: true, active: true });
  }
  focusTerminalOnNavigation(threadRef, terminalId);
}
