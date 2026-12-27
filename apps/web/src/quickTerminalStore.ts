import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { QUICK_TERMINAL_WINDOW_NAME } from "@t3tools/contracts/ipc";
import type { AnyRouter } from "@tanstack/react-router";
import { create } from "zustand";

import { useComposerDraftStore } from "./composerDraftStore";
import { readHomeProject } from "./homeDraft";
import { focusTerminal } from "./lib/terminalFocus";
import { readThreadShell } from "./state/entities";
import { createPopoutContainer, dressDrawnWindow } from "./threadPopoutStore";
import { resolveThreadRouteTarget } from "./threadRoutes";

/** Groups the quick terminals, which belong to a project and not to a thread. */
export const QUICK_TERMINAL_THREAD_ID = ThreadId.make("quick-terminal");

interface QuickTerminalWindow {
  readonly window: Window;
  readonly terminal: HTMLElement;
  readonly popups: HTMLElement;
}

export const useQuickTerminalStore = create<{
  readonly drop: QuickTerminalWindow | null;
  readonly projectRef: ScopedProjectRef | null;
  readonly shown: boolean;
}>(() => ({ drop: null, projectRef: null, shown: false }));

/** Each project keeps its own quick terminal, so its id names the project. */
export const quickTerminalId = (projectRef: ScopedProjectRef) => projectRef.projectId;

/** The project of the open thread, or else the one the home page would open. */
export function readQuickTerminalProject(router: AnyRouter): ScopedProjectRef | null {
  const target = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
  const thread =
    target?.kind === "server"
      ? readThreadShell(target.threadRef)
      : target?.kind === "draft"
        ? useComposerDraftStore.getState().getDraftSession(target.draftId)
        : null;
  if (thread) return scopeProjectRef(thread.environmentId, thread.projectId);
  const home = readHomeProject();
  return home && scopeProjectRef(home.environmentId, home.id);
}

let opening: Promise<QuickTerminalWindow | null> | null = null;

async function openWindow(): Promise<QuickTerminalWindow | null> {
  await window.desktopBridge?.allowThreadPopout(QUICK_TERMINAL_WINDOW_NAME);
  const child = window.open("about:blank", QUICK_TERMINAL_WINDOW_NAME, "popup");
  if (child === null) return null;
  const { stylesLoaded, stopMirroringStyles } = dressDrawnWindow(child, QUICK_TERMINAL_WINDOW_NAME);
  child.addEventListener("pagehide", () => {
    stopMirroringStyles();
    useQuickTerminalStore.setState({ drop: null, shown: false });
  });
  await stylesLoaded;
  if (child.closed) return null;
  const drop = {
    window: child,
    terminal: createPopoutContainer(child.document),
    popups: createPopoutContainer(child.document),
  };
  useQuickTerminalStore.setState({ drop });
  return drop;
}

export async function showQuickTerminal(projectRef: ScopedProjectRef | null): Promise<void> {
  const existing = useQuickTerminalStore.getState().drop;
  if (existing === null) {
    opening ??= openWindow().finally(() => {
      opening = null;
    });
    if ((await opening) === null) return;
  }
  useQuickTerminalStore.setState({ projectRef, shown: true });
  await window.desktopBridge?.showQuickTerminal(true);
  if (projectRef === null) return;
  focusTerminal(
    scopeThreadRef(projectRef.environmentId, QUICK_TERMINAL_THREAD_ID),
    quickTerminalId(projectRef),
  );
}

export async function hideQuickTerminal(): Promise<void> {
  useQuickTerminalStore.setState({ shown: false });
  await window.desktopBridge?.showQuickTerminal(false);
}

/** Hides a quick terminal that has the keyboard. One left behind another window comes forward. */
export function toggleQuickTerminal(router: AnyRouter): Promise<void> {
  const { drop, shown } = useQuickTerminalStore.getState();
  return shown && drop?.window.document.hasFocus()
    ? hideQuickTerminal()
    : showQuickTerminal(readQuickTerminalProject(router));
}

export function closeQuickTerminalWindow(): void {
  useQuickTerminalStore.getState().drop?.window.close();
}

/** The project a terminal of `QUICK_TERMINAL_THREAD_ID` belongs to. */
export const quickTerminalProjectId = (terminalId: string) => ProjectId.make(terminalId);
