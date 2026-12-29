import {
  terminalPresentations,
  type KnownTerminalSession,
} from "@t3tools/client-runtime/state/terminal";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useChatRightPanelStore, useWorkspaceRightPanel } from "./ChatRightPanelContext";
import type { CloseTerminal } from "../ThreadTerminalDrawer";
import { canCloseStopProgram } from "../../state/terminalSessions";
import { useMessages, msg } from "gt-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";

import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { Dispatch } from "react";
import type { ComposerHandleRef } from "../../composerHandleContext";
import { selectThreadTerminalUiState } from "../../terminalUiStateStore";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useThreadTerminalActions } from "../terminal/useThreadTerminalActions";
import { getTerminalLabel } from "@t3tools/shared/terminalLabelsCopy";
import { AuthTerminalReadScope, AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ProjectScript } from "@t3tools/contracts/project";
import { projectScriptTerminalInput } from "@t3tools/shared/projectScripts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { TerminalKeybindingCommand } from "@t3tools/contracts/keybindings";
import { useEffect, useEffectEvent, type SetStateAction } from "react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  balancePanes,
  MAX_PANES_PER_TAB,
  neighborPane,
  oppositePaneDirection,
  swapPanes,
  type PaneDirection,
  type PaneLayout,
} from "../../panes/paneTree";
import {
  selectThreadRightPanelState,
  type RightPanelSurface,
  startPanelOpen,
} from "../../rightPanelStore";
import { openUrlInPreview } from "../../browser/openFileInPreview";
import { isPreviewAvailableFor } from "../../browser/previewRuntime";
import { resolveDiscoveredServerUrl } from "../../browser/browserTargetResolver";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { cycleThreadTerminal } from "../../lib/cycleThreadTerminal";
import { requestWorkspaceFocus } from "../../lib/workspaceFocus";
import { uncoverTerminalDrawer } from "../../lib/revealThreadTerminal";
import { readRightPanelSheetLayout } from "../../hooks/useRightPanelSheetLayout";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { confirmTerminalClose } from "../../lib/terminalCloseConfirm";
import { findReusableProjectScriptTerminal } from "../../lib/projectScriptTerminal";
import { closingTerminalIds } from "../terminal/closingTerminals";
import { type TerminalContextSelection } from "../../lib/terminalContext";
import {
  focusActiveDrawerTerminal,
  focusActivePanelTerminal,
  focusTerminal,
  terminalViewportActions,
  type TerminalFocusOwner,
  type TerminalViewportActions,
} from "../../lib/terminalFocus";
import {
  registerTerminalActions,
  type TerminalActionHandler,
  type TerminalActionHandlers,
} from "../terminal/terminalActions";
import { terminalPaneLayout } from "../terminal/terminalPanes";
import { startTerminalRename } from "../terminal/terminalRenameStore";
import { useTerminalUiStateStore } from "../../terminalUiStateStore";
import {
  LAST_INVOKED_SCRIPT_BY_PROJECT_KEY,
  LastInvokedScriptByProjectSchema,
  makeThreadErrorSetter,
} from "../ChatView.logic";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { previewEnvironment } from "../../state/preview";
import { readEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
const SCRIPT_TERMINAL_COLS = 120;
const SCRIPT_TERMINAL_ROWS = 30;
/** What most programs expect; side by side needs this much for each pane. */
const NORMAL_OUTPUT_COLS = 80;
const MIN_STACKED_ROWS = 6;

const seenPresentations = new Map<string, string>();

export interface TerminalLaunchContext {
  threadId: ThreadId;
  cwd: string;
  worktreePath: string | null;
}

interface ChatTerminalActionsInput {
  readonly environmentId: EnvironmentId;
  readonly composerRef: ComposerHandleRef;
  readonly terminalUiState: ReturnType<typeof selectThreadTerminalUiState>;
  readonly activeThread: EnvironmentThreadShell | undefined;
  readonly activeThreadId: ThreadId | null;
  readonly activeThreadRef: ScopedThreadRef | null;
  readonly activeProject: EnvironmentProject | null;
  readonly activeRightPanelSurface: RightPanelSurface | null;
  readonly runningTerminalIds: ReadonlyArray<string>;
  readonly activeServerOrderedTerminalIds: ReadonlyArray<string>;
  readonly knownSessions: ReadonlyArray<KnownTerminalSession> | null;
  readonly activeTerminalLabelsById: ReadonlyMap<string, string>;
  readonly panelTerminalIds: ReadonlySet<string>;
  readonly canReuseTerminal: boolean;
  readonly gitCwd: string | null;
  readonly setTerminalUiLaunchContext: Dispatch<SetStateAction<TerminalLaunchContext | null>>;
  readonly setThreadError: ReturnType<typeof makeThreadErrorSetter>;
}

/**
 * The thread's terminals: the drawer's and the right panel's, and project scripts and chat
 * code blocks, which run in a reused or new drawer terminal.
 */
export function useChatTerminalActions(input: ChatTerminalActionsInput) {
  const rightPanelStore = useChatRightPanelStore();
  const workspace = useWorkspaceRightPanel();
  const m = useMessages();
  const view = useOwnerWindow();
  const presentTerminals = useEffectEvent(
    (
      activeThreadRef: ScopedThreadRef | null,
      knownSessions: ReadonlyArray<KnownTerminalSession> | null,
    ) => {
      if (activeThreadRef === null || knownSessions === null) return;
      const drawer = useTerminalUiStateStore.getState();
      for (const { id, terminalId, from, split } of terminalPresentations(knownSessions)) {
        const key = JSON.stringify([scopedThreadKey(activeThreadRef), terminalId]);
        if (seenPresentations.get(key) === id) continue;
        seenPresentations.delete(key);
        seenPresentations.set(key, id);
        if (seenPresentations.size > 512) {
          const oldest = seenPresentations.keys().next();
          if (!oldest.done) seenPresentations.delete(oldest.value);
        }
        const panel = rightPanelStore.getState();
        const panelState = selectThreadRightPanelState(panel.byThreadKey, activeThreadRef);
        const placed = panelState.surfaces.find(
          (surface) => surface.kind === "terminal" && surface.terminalIds.includes(terminalId),
        );
        const anchor =
          from === undefined
            ? undefined
            : panelState.surfaces.find(
                (surface) => surface.kind === "terminal" && surface.terminalIds.includes(from),
              );
        if (placed) {
          panel.activateSurface(activeThreadRef, placed.id);
          panel.activateTerminal(activeThreadRef, placed.id, terminalId);
        } else if (anchor?.kind === "terminal" && from !== undefined && split) {
          if (anchor.terminalIds.length >= MAX_PANES_PER_TAB) {
            panel.openTerminal(activeThreadRef, terminalId);
          } else {
            panel.activateTerminal(activeThreadRef, anchor.id, from);
            panel.splitTerminal(
              activeThreadRef,
              anchor.id,
              terminalId,
              split === "right" ? "horizontal" : "vertical",
            );
          }
        } else {
          const state = useTerminalUiStateStore.getState();
          const current = selectThreadTerminalUiState(
            state.terminalUiStateByThreadKey,
            activeThreadRef,
          );
          const grouped = current.terminalGroups.some(
            (group) =>
              group.terminalIds.includes(terminalId) &&
              from !== undefined &&
              group.terminalIds.includes(from),
          );
          const anchorExists =
            from !== undefined &&
            knownSessions.some((session) => session.target.terminalId === from);
          if (split && from !== undefined && anchorExists && !grouped) {
            drawer.ensureTerminal(activeThreadRef, from, { open: true });
            if (split === "right") drawer.splitTerminal(activeThreadRef, terminalId);
            else drawer.splitTerminalVertical(activeThreadRef, terminalId);
          } else {
            drawer.ensureTerminal(activeThreadRef, terminalId, { open: true });
          }
        }
        focusTerminal(activeThreadRef, terminalId);
      }
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- applies requests from the terminal metadata stream.
  useEffect(
    () => presentTerminals(input.activeThreadRef, input.knownSessions),
    [input.knownSessions, input.activeThreadRef],
  );

  const {
    environmentId,
    composerRef,
    terminalUiState,
    activeThread,
    activeThreadId,
    activeThreadRef,
    activeProject,
    activeRightPanelSurface,
    runningTerminalIds,
    activeServerOrderedTerminalIds,
    activeTerminalLabelsById,
    panelTerminalIds,
    canReuseTerminal,
    gitCwd,
    setTerminalUiLaunchContext,
    setThreadError,
  } = input;
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });

  const hasTerminalWriteAccess = () =>
    readEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const [lastInvokedScriptByProjectId, setLastInvokedScriptByProjectId] = useLocalStorage(
    LAST_INVOKED_SCRIPT_BY_PROJECT_KEY,
    {},
    LastInvokedScriptByProjectSchema,
  );
  const storeSetTerminalOpen = useTerminalUiStateStore((s) => s.setTerminalOpen);
  const storeEnsureTerminal = useTerminalUiStateStore((state) => state.ensureTerminal);
  const storeSplitTerminal = useTerminalUiStateStore((s) => s.splitTerminal);
  const storeSplitTerminalVertical = useTerminalUiStateStore((s) => s.splitTerminalVertical);
  const storeNewTerminal = useTerminalUiStateStore((s) => s.newTerminal);
  const storeCloseTerminal = useTerminalUiStateStore((s) => s.closeTerminal);
  const terminalActions = useThreadTerminalActions(activeThreadRef);

  const activeTerminalGroup =
    terminalUiState.terminalGroups.find(
      (group) => group.id === terminalUiState.activeTerminalGroupId,
    ) ??
    terminalUiState.terminalGroups.find((group) =>
      group.terminalIds.includes(terminalUiState.activeTerminalId),
    ) ??
    null;
  const addTerminalContextToDraft = (selection: TerminalContextSelection) => {
    composerRef.current?.addTerminalContext(selection);
  };
  const addTerminalContextToDraftStable = useStableCallback(addTerminalContextToDraft);
  const setTerminalOpen = (open: boolean) => {
    if (!activeThreadRef) return;
    storeSetTerminalOpen(activeThreadRef, open);
    focusActiveDrawerTerminal(activeThreadRef);
  };
  const setTerminalOpenStable = useStableCallback(setTerminalOpen);
  const uncoverDrawer = () => {
    if (
      !activeThreadRef ||
      !uncoverTerminalDrawer(activeThreadRef, { sheetLayout: readRightPanelSheetLayout(view) })
    )
      return false;
    // A closing sheet hands focus back to the message box, which drops the terminal's own waiting
    // request while the drawer still loads.
    requestWorkspaceFocus(
      { area: "terminal", selector: "[data-active-terminal] textarea" },
      view.document,
    );
    return true;
  };
  const toggleTerminalVisibility = () => {
    if (!activeThreadRef) return;
    const nextOpen = !terminalUiState.terminalOpen;
    if (
      nextOpen &&
      !readEnvironmentScope(environmentId, AuthTerminalReadScope) &&
      !hasTerminalWriteAccess()
    )
      return;
    // An open drawer behind the panel is shown, not closed unseen.
    if (uncoverDrawer() && !nextOpen) {
      focusActiveDrawerTerminal(activeThreadRef);
      return;
    }
    if (nextOpen && hasTerminalWriteAccess() && terminalUiState.terminalIds.length === 0) {
      // Server-created setup terminals exist before this client's drawer mounts.
      // Reuse them before allocating a shell from the still-empty UI state.
      // The server lists a closing terminal until its close finishes, which would end the reopen.
      const closingIds = new Set(closingTerminalIds(activeThreadRef));
      const isReusable = (id: string) => !panelTerminalIds.has(id) && !closingIds.has(id);
      const existingTerminalId =
        runningTerminalIds.find(isReusable) ?? activeServerOrderedTerminalIds.find(isReusable);
      if (existingTerminalId !== undefined) {
        storeEnsureTerminal(activeThreadRef, existingTerminalId, { open: true, active: true });
        focusActiveDrawerTerminal(activeThreadRef);
        return;
      }
      void terminalActions.launchTerminal({
        place: (terminalId) => storeEnsureTerminal(activeThreadRef, terminalId, { open: true }),
      })?.result;
      focusActiveDrawerTerminal(activeThreadRef);
      return;
    }
    setTerminalOpen(nextOpen);
  };
  const toggleTerminalVisibilityStable = useStableCallback(toggleTerminalVisibility);
  const createNewTerminal = () => {
    if (!activeThreadRef) return;
    const launched = terminalActions.launchTerminal({
      place: (terminalId) => storeNewTerminal(activeThreadRef, terminalId),
      startIn: terminalUiState.activeTerminalId,
    });
    if (!launched) return;
    focusTerminal(activeThreadRef, launched.terminalId);
    void launched.result;
  };
  const createNewTerminalStable = useStableCallback(createNewTerminal);
  const splitTerminal = (direction: "horizontal" | "vertical" = "horizontal") => {
    if (!activeThreadRef) return;
    const launched = terminalActions.launchTerminal({
      place: (terminalId) =>
        direction === "vertical"
          ? storeSplitTerminalVertical(activeThreadRef, terminalId)
          : storeSplitTerminal(activeThreadRef, terminalId),
      startIn: terminalUiState.activeTerminalId,
    });
    if (!launched) return;
    focusTerminal(activeThreadRef, launched.terminalId);
    void launched.result;
  };
  const splitTerminalStable = useStableCallback(splitTerminal);
  const closeTerminal = (terminalId: string) => {
    if (!hasTerminalWriteAccess() || !activeThreadRef) return;
    terminalActions.closeTerminals(activeThreadRef, [terminalId], () =>
      storeCloseTerminal(activeThreadRef, terminalId),
    );
    focusActiveDrawerTerminal(activeThreadRef);
  };
  /** Resolves to the terminal that took the command, or null when none did. */
  const [scriptTerminals, setScriptTerminals] = useState<{
    thread: ScopedThreadRef;
    scripts: ReadonlyMap<string, string>;
  } | null>(null);
  const runningProjectScriptName =
    scriptTerminals?.thread.environmentId === activeThreadRef?.environmentId &&
    scriptTerminals?.thread.threadId === activeThreadRef?.threadId
      ? runningTerminalIds.map((id) => scriptTerminals?.scripts.get(id)).find(Boolean)
      : undefined;

  const runProjectScript = async (
    script: ProjectScript,
    options?: {
      cwd?: string;
      env?: Record<string, string>;
      worktreePath?: string | null;
      preferNewTerminal?: boolean;
      rememberAsLastInvoked?: boolean;
      shellHistory?: "preserve" | "suppress";
    },
  ): Promise<string | null> => {
    if (!hasTerminalWriteAccess() || !activeThreadId || !activeProject || !activeThread) {
      return null;
    }
    if (options?.rememberAsLastInvoked !== false) {
      setLastInvokedScriptByProjectId((current) => {
        if (current[activeProject.id] === script.id) return current;
        return { ...current, [activeProject.id]: script.id };
      });
    }
    const targetCwd = options?.cwd ?? gitCwd ?? activeProject.workspaceRoot;
    const reusableTerminalId =
      script.stopOnSettle ||
      options?.preferNewTerminal ||
      !canReuseTerminal ||
      !readEnvironmentScope(environmentId, AuthTerminalReadScope)
        ? null
        : findReusableProjectScriptTerminal({
            // Server sessions cover drawer terminals this client has not opened yet, such as one
            // another window started; the helper drops panel-owned and setup-script shells.
            drawerTerminalIds: [
              ...new Set([...terminalUiState.terminalIds, ...activeServerOrderedTerminalIds]),
            ],
            activeTerminalId: terminalUiState.activeTerminalId,
            panelTerminalIds,
            runningTerminalIds,
            closingTerminalIds: activeThreadRef ? closingTerminalIds(activeThreadRef) : [],
          });
    const targetWorktreePath = options?.worktreePath ?? activeThread.worktreePath ?? null;

    setTerminalUiLaunchContext({
      threadId: activeThreadId,
      cwd: targetCwd,
      worktreePath: targetWorktreePath,
    });
    if (!activeThreadRef) {
      return null;
    }

    const openPanel = startPanelOpen();
    const launched = terminalActions.launchTerminal({
      // The drawer opens with the target already placed: opening it empty would claim
      // DEFAULT_THREAD_TERMINAL_ID, which a right-panel terminal may already own.
      place: (terminalId) =>
        reusableTerminalId === null
          ? storeNewTerminal(activeThreadRef, terminalId)
          : storeEnsureTerminal(activeThreadRef, terminalId, { open: true }),
      ...(reusableTerminalId === null
        ? { size: { cols: SCRIPT_TERMINAL_COLS, rows: SCRIPT_TERMINAL_ROWS } }
        : { terminalId: reusableTerminalId }),
      location: { cwd: targetCwd, worktreePath: targetWorktreePath },
      stopOnSettle: script.stopOnSettle ?? false,
      ...(options?.env ? { extraEnv: options.env } : {}),
    });
    if (!launched) return null;
    uncoverDrawer();
    const targetTerminalId = launched.terminalId;
    focusTerminal(activeThreadRef, targetTerminalId);
    const reportFailure = (error?: unknown) =>
      setThreadError(
        activeThreadId,
        thrownErrorMessage(error, m) ?? m(msg`Failed to run script "${{ name: script.name }}".`),
      );
    const openResult = await launched.result;
    if (openResult._tag === "Failure") {
      if (!isAtomCommandInterrupted(openResult))
        reportFailure(squashAtomCommandFailure(openResult));
      return null;
    }

    const writeResult = await terminalActions.writeToTerminal(
      targetTerminalId,
      options?.shellHistory === "preserve"
        ? `${script.command}\r`
        : projectScriptTerminalInput(script.command),
      reportFailure,
    );
    if (!writeResult) return null;
    if (writeResult._tag === "Failure") {
      if (!isAtomCommandInterrupted(writeResult))
        reportFailure(squashAtomCommandFailure(writeResult));
      return null;
    }
    if (options?.rememberAsLastInvoked !== false) {
      setScriptTerminals((current) => {
        const previous =
          current?.thread.environmentId === activeThreadRef.environmentId &&
          current.thread.threadId === activeThreadRef.threadId
            ? [...current.scripts].filter(([id]) => runningTerminalIds.includes(id))
            : [];
        return {
          thread: activeThreadRef,
          scripts: new Map([...previous, [targetTerminalId, script.name]]),
        };
      });
    }
    if (
      script.autoOpenPreview &&
      script.previewUrl &&
      isPreviewAvailableFor(activeThreadRef.environmentId)
    ) {
      const previewResult = await openUrlInPreview({
        threadRef: activeThreadRef,
        url: resolveDiscoveredServerUrl(activeThreadRef.environmentId, script.previewUrl),
        openPreview,
        openPanel,
      });
      if (previewResult._tag === "Failure" && !isAtomCommandInterrupted(previewResult)) {
        const error = squashAtomCommandFailure(previewResult);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: m(msg("Could not open preview")),
            description: thrownErrorMessage(error, m) ?? m(msg("An unexpected error occurred.")),
          }),
        );
      }
    }
    return targetTerminalId;
  };
  const runProjectScriptStable = useStableCallback(runProjectScript);

  const runShellCommand = (command: string) => {
    void runProjectScript(
      {
        id: "chat-code-block",
        name: m(msg("Chat code block")),
        command,
        icon: "play",
        runOnWorktreeCreate: false,
      },
      { rememberAsLastInvoked: false, shellHistory: "preserve" },
    );
  };
  const runShellCommandStable = useStableCallback(runShellCommand);
  const runFoxCommandStable = useStableCallback((name: string, command: string) =>
    runProjectScript(
      { id: "fox", name, command, icon: "play", runOnWorktreeCreate: false },
      { rememberAsLastInvoked: false },
    ),
  );
  const addTerminalSurface = () => {
    if (!activeThreadRef) return;
    const launched = terminalActions.launchTerminal({
      place: (terminalId) => rightPanelStore.getState().openTerminal(activeThreadRef, terminalId),
      startIn:
        activeRightPanelSurface?.kind === "terminal"
          ? activeRightPanelSurface.activeTerminalId
          : undefined,
    });
    if (!launched) return;
    workspace?.rememberTerminal(launched.terminalId);
    focusTerminal(activeThreadRef, launched.terminalId);
    void launched.result;
  };
  const addTerminalSurfaceStable = useStableCallback(addTerminalSurface);
  const splitPanelTerminal = (direction: "horizontal" | "vertical" = "horizontal") => {
    if (!activeThreadRef || activeRightPanelSurface?.kind !== "terminal") return;
    if (activeRightPanelSurface.terminalIds.length >= MAX_PANES_PER_TAB) {
      return addTerminalSurface();
    }
    const surfaceId = activeRightPanelSurface.id;
    const launched = terminalActions.launchTerminal({
      place: (terminalId) =>
        rightPanelStore.getState().splitTerminal(activeThreadRef, surfaceId, terminalId, direction),
      startIn: activeRightPanelSurface.activeTerminalId,
    });
    if (!launched) return;
    focusTerminal(activeThreadRef, launched.terminalId);
    void launched.result;
  };
  const splitPanelTerminalToFit = useStableCallback(() => {
    const besideChat = workspace === null || workspace.paneActionsMount !== null;
    const grid =
      besideChat && activeThreadRef && activeRightPanelSurface?.kind === "terminal"
        ? terminalViewportActions(
            activeThreadRef,
            activeRightPanelSurface.activeTerminalId,
          )?.fittingGrid()
        : undefined;
    const stacks =
      grid !== undefined && grid.cols < 2 * NORMAL_OUTPUT_COLS && grid.rows >= 2 * MIN_STACKED_ROWS;
    splitPanelTerminal(stacks ? "vertical" : "horizontal");
  });
  const activatePanelTerminal = (terminalId: string) => {
    if (!activeThreadRef) return;
    const store = rightPanelStore.getState();
    const surface = selectThreadRightPanelState(store.byThreadKey, activeThreadRef).surfaces.find(
      (entry) => entry.kind === "terminal" && entry.terminalIds.includes(terminalId),
    );
    if (!surface) return;
    store.activateTerminal(activeThreadRef, surface.id, terminalId);
    focusTerminal(activeThreadRef, terminalId);
  };
  const activatePanelTerminalStable = useStableCallback(activatePanelTerminal);
  const closePanelTerminal: CloseTerminal = (
    terminalId,
    target = activeThreadRef ?? undefined,
    options,
  ) => {
    if (!target || !readEnvironmentScope(target.environmentId, AuthTerminalOperateScope)) return;
    const store = rightPanelStore.getState();
    const surface = selectThreadRightPanelState(store.byThreadKey, target).surfaces.find(
      (entry) => entry.kind === "terminal" && entry.terminalIds.includes(terminalId),
    );
    if (!surface) return;
    terminalActions.closeTerminals(
      target,
      [terminalId],
      () => {
        storeCloseTerminal(target, terminalId);
        store.closeTerminal(target, surface.id, terminalId);
      },
      options,
    );
    focusActivePanelTerminal(target);
  };
  const closePanelTerminalStable = useStableCallback(closePanelTerminal);
  const canStopProgram = (terminalId: string) =>
    activeThreadRef !== null && canCloseStopProgram(activeThreadRef, [terminalId]);
  const requestCloseTerminal = (terminalId: string) => {
    if (!hasTerminalWriteAccess()) return;
    const label = activeTerminalLabelsById.get(terminalId) ?? getTerminalLabel(terminalId, m);
    void confirmTerminalClose([label], view, canStopProgram(terminalId)).then((confirmed) => {
      if (confirmed && readEnvironmentScope(environmentId, AuthTerminalOperateScope)) {
        closeTerminal(terminalId);
      }
    });
  };
  const requestCloseTerminalStable = useStableCallback(requestCloseTerminal);
  const requestClosePanelTerminal = (terminalId: string) => {
    if (!hasTerminalWriteAccess()) return;
    const label = activeTerminalLabelsById.get(terminalId) ?? getTerminalLabel(terminalId, m);
    void confirmTerminalClose([label], view, canStopProgram(terminalId)).then((confirmed) => {
      if (confirmed && readEnvironmentScope(environmentId, AuthTerminalOperateScope)) {
        closePanelTerminal(terminalId);
      }
    });
  };
  const requestClosePanelTerminalStable = useStableCallback(requestClosePanelTerminal);
  const openTerminalIfClosed = () => {
    uncoverDrawer();
    if (!terminalUiState.terminalOpen) setTerminalOpen(true);
  };
  /** The tab an action is about: the focused one, or else the one on screen. */
  const shownTab = (owner: TerminalFocusOwner | null) => {
    if (!activeThreadRef) return null;
    const isDrawer = owner === "drawer" || (owner === null && terminalUiState.terminalOpen);
    if (isDrawer && terminalUiState.terminalOpen && activeTerminalGroup) {
      return {
        panes: activeTerminalGroup,
        activate: (id: string) =>
          useTerminalUiStateStore.getState().setActiveTerminal(activeThreadRef, id),
        moveToTab: () =>
          useTerminalUiStateStore
            .getState()
            .moveTerminalToTab(activeThreadRef, terminalUiState.activeTerminalId),
        terminalId: terminalUiState.activeTerminalId,
        setLayout: (layout: PaneLayout) =>
          useTerminalUiStateStore
            .getState()
            .setPaneLayout(activeThreadRef, activeTerminalGroup.id, layout),
      };
    }
    if (isDrawer || activeRightPanelSurface?.kind !== "terminal") return null;
    return {
      panes: activeRightPanelSurface,
      activate: (id: string) =>
        rightPanelStore
          .getState()
          .activateTerminal(activeThreadRef, activeRightPanelSurface.id, id),
      moveToTab: () =>
        rightPanelStore
          .getState()
          .moveTerminalToTab(
            activeThreadRef,
            activeRightPanelSurface.id,
            activeRightPanelSurface.activeTerminalId,
          ),
      terminalId: activeRightPanelSurface.activeTerminalId,
      setLayout: (layout: PaneLayout) =>
        rightPanelStore
          .getState()
          .setPaneLayout(activeThreadRef, activeRightPanelSurface.id, layout),
    };
  };
  const onViewport =
    (run: (actions: TerminalViewportActions) => boolean | void): TerminalActionHandler =>
    ({ terminalFocusOwner }) => {
      const tab = shownTab(terminalFocusOwner);
      const actions =
        tab && activeThreadRef && terminalViewportActions(activeThreadRef, tab.terminalId);
      return actions ? run(actions) : false;
    };
  const lastTerminalNeighbors = useRef(new Map<string, string>());
  const focusDirection =
    (direction: PaneDirection): TerminalActionHandler =>
    ({ terminalFocusOwner }) => {
      const tab = terminalFocusOwner ? shownTab(terminalFocusOwner) : null;
      if (tab && activeThreadRef) {
        const neighbors = lastTerminalNeighbors.current;
        const key = scopedThreadKey(activeThreadRef);
        const next = neighborPane(
          terminalPaneLayout(tab.panes).root,
          tab.terminalId,
          direction,
          neighbors.get(JSON.stringify([key, tab.terminalId, direction])),
        );
        if (next !== null) {
          neighbors.set(
            JSON.stringify([key, next, oppositePaneDirection[direction]]),
            tab.terminalId,
          );
          tab.activate(next);
          focusTerminal(activeThreadRef, next);
          return true;
        }
      }
      if (workspace?.focusPaneDirection(direction)) return true;
      return tab !== null || workspace !== null;
    };

  // A focused right-panel terminal takes the split/new/close chords; otherwise they act on the drawer.
  const shortcuts = {
    "terminal.toggle": () => {
      if (
        !terminalUiState.terminalOpen &&
        !readEnvironmentScope(environmentId, AuthTerminalReadScope) &&
        !hasTerminalWriteAccess()
      )
        return false;
      toggleTerminalVisibility();
    },
    "terminal.previous": ({ terminalFocusOwner }) => {
      if (!activeThreadRef || !terminalFocusOwner) return false;
      return cycleThreadTerminal(activeThreadRef, terminalFocusOwner, "previous");
    },
    "terminal.next": ({ terminalFocusOwner }) => {
      if (!activeThreadRef || !terminalFocusOwner) return false;
      return cycleThreadTerminal(activeThreadRef, terminalFocusOwner, "next");
    },
    "terminal.split": ({ terminalFocusOwner }) => {
      if (!hasTerminalWriteAccess()) return false;
      if (terminalFocusOwner === "right-panel") return void splitPanelTerminal();
      openTerminalIfClosed();
      splitTerminal();
    },
    "terminal.splitVertical": ({ terminalFocusOwner }) => {
      if (!hasTerminalWriteAccess()) return false;
      if (terminalFocusOwner === "right-panel") return void splitPanelTerminal("vertical");
      openTerminalIfClosed();
      splitTerminal("vertical");
    },
    "terminal.close": ({ terminalFocusOwner }) => {
      if (!hasTerminalWriteAccess()) return false;
      if (terminalFocusOwner === "right-panel" && activeRightPanelSurface?.kind === "terminal") {
        requestClosePanelTerminal(activeRightPanelSurface.activeTerminalId);
        return;
      }
      if (terminalUiState.terminalOpen) requestCloseTerminal(terminalUiState.activeTerminalId);
    },
    "terminal.new": ({ terminalFocusOwner }) => {
      if (!hasTerminalWriteAccess()) return false;
      if (terminalFocusOwner === "right-panel") return void addTerminalSurface();
      openTerminalIfClosed();
      createNewTerminal();
    },
    "terminal.zoom": ({ terminalFocusOwner }) => {
      const tab = shownTab(terminalFocusOwner);
      if (!tab || tab.panes.terminalIds.length < 2) return false;
      const layout = terminalPaneLayout(tab.panes);
      tab.setLayout({ ...layout, zoomed: !layout.zoomed });
    },
    "terminal.focusLeft": focusDirection("left"),
    "terminal.focusRight": focusDirection("right"),
    "terminal.focusUp": focusDirection("up"),
    "terminal.focusDown": focusDirection("down"),
    "terminal.swapPane": ({ terminalFocusOwner }) => {
      const tab = shownTab(terminalFocusOwner);
      if (!tab || tab.panes.terminalIds.length < 2) return false;
      const index = tab.panes.terminalIds.indexOf(tab.terminalId);
      const next = tab.panes.terminalIds[(index + 1) % tab.panes.terminalIds.length]!;
      const layout = terminalPaneLayout(tab.panes);
      tab.setLayout({ ...layout, root: swapPanes(layout.root, tab.terminalId, next) });
    },
    "terminal.movePaneToTab": ({ terminalFocusOwner }) => {
      const tab = shownTab(terminalFocusOwner);
      if (!tab || !activeThreadRef || tab.panes.terminalIds.length < 2) return false;
      tab.moveToTab();
      focusTerminal(activeThreadRef, tab.terminalId);
    },
    "terminal.balancePanes": ({ terminalFocusOwner }) => {
      const tab = shownTab(terminalFocusOwner);
      if (tab && tab.panes.terminalIds.length > 1) {
        const layout = terminalPaneLayout(tab.panes);
        tab.setLayout({ ...layout, root: balancePanes(layout.root), zoomed: false });
        return true;
      }
      return workspace?.balanceWorkspacePanes() ?? false;
    },
    "terminal.rename": ({ terminalFocusOwner }) => {
      const tab = shownTab(terminalFocusOwner);
      if (!tab || !activeThreadRef || !hasTerminalWriteAccess()) return false;
      startTerminalRename(activeThreadRef, tab.terminalId);
    },
    "terminal.writeMessage": onViewport((actions) => actions.writeMessage()),
    "terminal.find": onViewport((actions) => actions.find()),
    "terminal.clear": onViewport((actions) => actions.clear()),
    "terminal.selectAll": onViewport((actions) => actions.selectAll()),
    "terminal.scrollToBottom": onViewport((actions) => actions.scrollToBottom()),
    "terminal.previousCommand": onViewport((actions) => actions.jumpToCommand("previous")),
    "terminal.nextCommand": onViewport((actions) => actions.jumpToCommand("next")),
  } satisfies TerminalActionHandlers;
  const activeThreadKey = activeThreadRef ? scopedThreadKey(activeThreadRef) : null;
  const showPaletteTerminal = useEffectEvent(
    (focusOwner: TerminalFocusOwner | null, terminalId: string) => {
      const tab = shownTab(focusOwner);
      if (!tab?.panes.terminalIds.includes(terminalId)) return false;
      // Something else may have been activated while the palette was open.
      if (tab.terminalId !== terminalId) flushSync(() => tab.activate(terminalId));
      return true;
    },
  );
  const runFromPalette = useEffectEvent(
    (command: TerminalKeybindingCommand, focusOwner: TerminalFocusOwner | null) => {
      const shownOwner = terminalUiState.terminalOpen
        ? "drawer"
        : activeRightPanelSurface?.kind === "terminal"
          ? "right-panel"
          : null;
      const directional =
        command === "terminal.focusLeft" ||
        command === "terminal.focusRight" ||
        command === "terminal.focusUp" ||
        command === "terminal.focusDown";
      shortcuts[command]({
        terminalFocusOwner: directional ? focusOwner : (focusOwner ?? shownOwner),
      });
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the shown thread's terminal actions with the palette, which is mounted outside the chat
  useEffect(() => {
    if (activeThreadKey === null) return;
    return registerTerminalActions(activeThreadKey, (command, owner, terminalId) => {
      if (terminalId !== undefined && !showPaletteTerminal(owner, terminalId)) return false;
      runFromPalette(command, owner);
      return true;
    });
  }, [activeThreadKey]);
  return {
    shortcuts,
    activatePanelTerminalStable,
    addTerminalContextToDraftStable,
    addTerminalSurfaceStable,
    closePanelTerminalStable,
    createNewTerminalStable,
    lastInvokedScriptByProjectId,
    requestClosePanelTerminalStable,
    requestCloseTerminalStable,
    runProjectScriptStable,
    runningProjectScriptName,
    runShellCommandStable,
    runFoxCommandStable,
    setTerminalOpenStable,
    splitPanelTerminalToFit,
    splitTerminalStable,
    renameTerminal: terminalActions.renameTerminal,
    toggleTerminalVisibilityStable,
  };
}
