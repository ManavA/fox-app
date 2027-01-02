import {
  WORKSPACE_TAB_COMMANDS,
  type WorkspaceTabCommand,
  type TerminalKeybindingCommand,
} from "@t3tools/contracts/keybindings";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { threadEnvironment } from "../state/threads";
import { readEnvironmentScope } from "../state/session";
import { useMarkThreadUnread } from "../hooks/useThreadActions";
import {
  WORKSPACE_MUTED_KEY,
  WORKSPACE_UNREAD_KEY,
  workspaceTargetKey,
  workspaceTargetKeys,
} from "./workspaceTabPreferences";
import type { WorkspaceTabActions } from "./WorkspaceTabs";
import { confirmNativeReturn, useAgentTerminal } from "../state/agentTerminal";
import { isElectron } from "../env";
import { cn } from "../lib/utils";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../terminalUiStateStore";
import {
  composerDraftHasUserContent,
  useComposerDraftStore,
  type DraftId,
} from "../composerDraftStore";
import { workspaceTabRoute } from "./workspaceTabRoute";
import { Button } from "../components/ui/button";
import { closeOpenPopups } from "../components/ui/open-popups";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../components/ui/menu";
import { useThreadPreviewState } from "../previewStateStore";
import { useClientSettings } from "../hooks/useSettings";
import {
  AGENT_TERMINAL_ID,
  NATIVE_TERMINAL_AGENTS,
  nativeAgentMatchesProvider,
  readNativeTerminalId,
} from "@t3tools/contracts/terminal";
import { useThreadTerminalActions } from "../components/terminal/useThreadTerminalActions";
import {
  focusActiveDrawerTerminal,
  focusActivePanelTerminal,
  focusTerminal,
  getTerminalFocusOwner,
  readFocusedTerminal,
  focusTerminalOnNavigation,
  terminalViewportActions,
} from "../lib/terminalFocus";
import { confirmTerminalClose } from "../lib/terminalCloseConfirm";
import { useOwnerWindow } from "../lib/ownerWindow";
import { readTerminalRunState, useKnownTerminalSessions } from "../state/terminalSessions";
import {
  neighborPane,
  oppositePaneDirection,
  paneIds,
  removePane,
  setSplitRatio,
  type PaneDirection,
  type PaneDivider,
  type SplitDirection,
} from "../panes/paneTree";
import ChatMarkdown from "../components/ChatMarkdown";
import {
  CommandOutputPanel,
  useCommandOutputStreaming,
} from "../components/chat/CommandOutputPanel";
import {
  useProject,
  useQuietThreadVisibleTurnItemsValue,
  useThreadWorkspace,
} from "../state/entities";
import { useWorkspaceMutationId } from "../hooks/useWorkspaceRevision";
import { useChangesFileCount } from "../components/diffs/useChangesFileCount";
import { observeResize } from "../lib/observeResize";
import { useStableCallback } from "../hooks/useStableCallback";
import {
  blockConfirmationShortcut,
  blockMediaDialogNavigation,
  readFocusContext,
  registerCommands,
} from "../shortcuts/dispatcher";
import { resolveWorkspacePrefix, WORKSPACE_PREFIX_HINT_DELAY } from "./workspacePrefix";
import { runTerminalAction, TERMINAL_ACTIONS } from "../components/terminal/terminalActions";
import { createPortal } from "react-dom";
import { resolveWorkspaceShortcut } from "./workspaceShortcuts";
import { isCommandPaletteOpen } from "../commandPaletteBus";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useAtomValue } from "@effect/atom-react";
import { environmentServerConfigsAtom, primaryServerKeybindingsAtom } from "../state/server";
import {
  AuthOrchestrationOperateScope,
  AuthPreviewOperateScope,
  AuthTerminalOperateScope,
  AuthTerminalReadScope,
  AuthFilesystemReadScope,
} from "@t3tools/contracts/auth";
import { msg, useGT, useMessages } from "gt-react";
import { ArrowLeftIcon, PlusIcon, XIcon } from "lucide-react";
import { PaneSplit, type SplitResizeLimits } from "../panes/PaneSplit";
import { RightPanelSheet } from "../components/RightPanelSheet";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { useLocalStorage } from "../hooks/useLocalStorage";
import * as Schema from "effect/Schema";
import {
  balanceWorkspacePanes,
  minimumWorkspacePaneWidth,
  workspaceDisplayTree,
  workspacePaneSplit,
  workspaceSidePane,
  workspaceSplitPath,
} from "./workspacePaneSizing";
import { useEnvironmentScope } from "../state/session";
import { isPreviewAvailableFor } from "../browser/previewRuntime";
import {
  SplitMenu,
  WORKSPACE_SPLIT_PANES,
  WorkspacePaneShortcut,
  workspacePaneShowsSurface,
  type SplitPaneKind,
} from "./SplitMenu";
import { scopedProjectKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigate } from "@tanstack/react-router";
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useStore } from "zustand";
import { useLeaveOpenPage } from "../components/sidebar/mainAppLocation";
import { setTabStrip } from "../components/usePageArea";
import { TabsRightPanelProvider } from "../components/chat/ChatRightPanelContext";
import { RightPanelMaximizeControl } from "../components/chat/PanelLayoutControls";
import { readThreadShell } from "../state/entities";
import { useThreadPopoutStore } from "../threadPopoutStore";
import {
  reopenLastWorkspaceTab,
  restoreRequestedWorkspacePanel,
  workspaceLayoutStore,
} from "../workspaceLayoutStore";
import { GlideScope } from "../motion";
import { SidebarAttention } from "../components/peek/AttentionList";
import { useSidebar } from "../components/ui/sidebar";
import {
  isOpeningPanelInPlace,
  selectActiveRightPanelSurface,
  useRightPanelStore,
} from "../rightPanelStore";
import {
  closeWorkspaceTabs,
  findWorkspaceTab,
  moveWorkspaceTab,
  openWorkspaceTab,
  setWorkspaceSecondPane,
  workspaceMainTerminalId,
  updateWorkspaceTab,
  workspacePaneForSurface,
  workspaceTabFocus,
  type WorkspaceLayout,
  type WorkspaceTab,
} from "./workspaceLayout";
import {
  CompactWorkspaceTabs,
  WorkspaceChatPane,
  WorkspaceTabPanel,
  WorkspaceTabs,
} from "./WorkspaceTabs";

import { useWorkspaceTabLaunch } from "./useWorkspaceTabLaunch";
import { terminalEnvironment } from "../state/terminal";
import { useAtomCommand } from "../state/use-atom-command";

declare module "@tanstack/react-router" {
  interface HistoryState {
    workspacePrimary?: ScopedThreadRef;
    workspaceEmpty?: true;
  }
}

const TAB_GLIDES = '[data-glide^="tab:"], [data-glide="tab-surface"]';

function CollapsedSidebarAttention() {
  const { state, isMobile } = useSidebar();
  // A phone shows the same notice above the page.
  return state === "collapsed" && !isMobile ? <SidebarAttention /> : null;
}

export function WorkspaceView({
  thread,
  draftId,
  addressThread,
  preservePaneFocus,
  background,
  project,
  children,
  renderChat,
}: {
  readonly thread: ScopedThreadRef;
  readonly draftId: DraftId | undefined;
  readonly addressThread: ScopedThreadRef;
  readonly preservePaneFocus: boolean;
  readonly background: boolean;
  readonly project: ScopedProjectRef;
  readonly children: ReactNode;
  readonly renderChat: (thread: ScopedThreadRef, host: ScopedThreadRef) => ReactNode;
}) {
  const navigate = useNavigate();
  const leaveOpenPage = useLeaveOpenPage();
  const workspaceId = useId();
  const view = useOwnerWindow();
  const terminalActions = useThreadTerminalActions(thread);
  const { continueInTerminal, returnToFox } = useAgentTerminal();
  const [renamingTab, setRenamingTab] = useState<string | null>(null);
  const [mutedTabs, setMutedTabs] = useLocalStorage(WORKSPACE_MUTED_KEY, [], workspaceTargetKeys);
  const [unreadTabs, setUnreadTabs] = useLocalStorage(
    WORKSPACE_UNREAD_KEY,
    [],
    workspaceTargetKeys,
  );
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    label: "rename workspace chat",
  });
  const renameTerminalCommand = useAtomCommand(
    terminalEnvironment.rename,
    "rename workspace terminal",
  );
  const markThreadUnread = useMarkThreadUnread();
  const [returningToFox, setReturningToFox] = useState(false);
  const tabLaunch = useWorkspaceTabLaunch(project);
  const adoptNative = useAtomCommand(terminalEnvironment.adoptNative, "adopt native session");
  const recheckTerminalTab = useAtomCommand(terminalEnvironment.recheckTab, "inspect terminal tab");
  const resumeTerminal = useAtomCommand(terminalEnvironment.open, "resume terminal");
  const m = useMessages();
  const pinned = useClientSettings((settings) => settings.pinnedWorkspacePane);
  const gt = useGT();
  const [mount, setMount] = useState<HTMLElement | null>(null);
  const [paneRegion, setPaneRegion] = useState<HTMLElement | null>(null);
  const chatRegion = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const phone = useMediaQuery("max-sm");
  const dockWidth = useMediaQuery("max-md") ? 0 : width;
  const [detailsExpanded, setDetailsExpanded] = useLocalStorage(
    "t3code:workspace-panel-details-expanded",
    false,
    Schema.Boolean,
  );
  const [paneTitleMount, setPaneTitleMount] = useState<HTMLDivElement | null>(null);
  const [mainTerminalMount, setMainTerminalMount] = useState<HTMLDivElement | null>(null);
  const [titleMount, setTitleMount] = useState<HTMLDivElement | null>(null);
  const [paneActionsMount, setPaneActionsMount] = useState<HTMLDivElement | null>(null);
  const [detailsButtonMount, setDetailsButtonMount] = useState<HTMLDivElement | null>(null);
  const [detailsMount, setDetailsMount] = useState<HTMLDivElement | null>(null);
  const [sheet, setSheet] = useState<{ tab: string; pane: string } | null>(null);
  const splitButton = useRef<HTMLButtonElement>(null);
  const newTabButton = useRef<HTMLButtonElement>(null);
  const prefixArmedAt = useRef<number | null>(null);
  const prefixTimer = useRef<number | undefined>(undefined);
  const [prefixHint, setPrefixHint] = useState<HTMLElement | null>(null);
  const paneNeighbors = useRef(new Map<string, string>());
  const workspacePanel = useRef<HTMLDivElement>(null);
  const terminalPrefixKey = useClientSettings((settings) => settings.terminalPrefixKey);
  const measure = useStableCallback((node: HTMLDivElement | null) => {
    workspacePanel.current = node;
    if (!node) return;
    const update = () => setWidth(node.clientWidth);
    update();
    return observeResize(node, update);
  });

  const layout = useStore(workspaceLayoutStore, (state) => state.layout);
  const { environmentId, threadId } = thread;
  const { projectId } = project;
  const active = scopedThreadKey(thread);
  const key = scopedProjectKey(project);
  const space = layout.spaces.find((candidate) => scopedProjectKey(candidate.project) === key);
  const savedTab = space?.tabs.find((candidate) => candidate.id === active);
  const mainTerminalId = workspaceMainTerminalId(savedTab);
  const agentTab = savedTab?.terminalTabId === AGENT_TERMINAL_ID;
  const agentInTab = agentTab && mainTerminalId === undefined;
  const tab =
    savedTab && agentInTab
      ? {
          ...setWorkspaceSecondPane(
            { ...savedTab, root: "chat", panes: { chat: { kind: "chat", thread } } },
            { kind: "terminal", thread, terminalId: AGENT_TERMINAL_ID },
          ),
          focusedPane: "beside",
          zoomed: true,
        }
      : savedTab;
  const tabPane = tab?.panes.beside;
  const paneKey = tab ? workspaceTabFocus(tab).paneId : "chat";
  const selectedSurface = useRightPanelStore((state) =>
    selectActiveRightPanelSurface(state.byThreadKey, thread),
  );
  const panelKind = selectedSurface ? workspacePaneForSurface(selectedSurface.kind) : null;
  const side = tab && workspaceSidePane(tab);
  const displayRoot = tab
    ? agentInTab
      ? tab.root
      : workspaceDisplayTree(tab, dockWidth, panelKind)
    : "chat";
  const shownPanes = paneIds(displayRoot);
  const compact = tab !== undefined && shownPanes.length < paneIds(tab.root).length;
  const besideDocked = shownPanes.includes("beside");
  const zoomed = tab?.zoomed === true && besideDocked;
  const chatInTitleRow =
    !phone && !zoomed && mainTerminalId === undefined && shownPanes.includes("chat");
  const titlebar = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- an open page measures where the tabs end
  useLayoutEffect(() => {
    setTabStrip(titlebar.current);
    return () => setTabStrip(null);
  }, []);

  const showPaneFocus = !zoomed && shownPanes.length > 1;
  const sheetPane =
    !background &&
    !zoomed &&
    sheet?.tab === active &&
    tab?.panes[sheet.pane] &&
    !shownPanes.includes(sheet.pane)
      ? sheet.pane
      : undefined;
  if (sheet?.tab === active && sheetPane === undefined && !background) setSheet(null);
  const sideVisible =
    side !== undefined &&
    (zoomed ? paneKey === side : shownPanes.includes(side) || sheetPane === side);
  const detailsPane =
    sheetPane ??
    (zoomed
      ? paneKey === "chat"
        ? undefined
        : paneKey
      : sideVisible
        ? side
        : shownPanes.find((pane) => pane !== "chat"));
  const kind = tabPane?.kind === "chat" ? null : (tabPane?.kind ?? null);
  const isPaneOpen = (pane: SplitPaneKind) =>
    sideVisible &&
    (kind === pane || (kind === "panel" && workspacePaneShowsSurface(pane, selectedSurface)));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves keyboard focus to the opened docked pane
  useLayoutEffect(() => {
    if (background || !besideDocked || paneKey !== "beside" || !paneRegion) return;
    if (!paneRegion.contains(view.document.activeElement))
      paneRegion.focus({ preventScroll: true });
  }, [background, besideDocked, paneKey, paneRegion, view]);
  const streamsOutput = useCommandOutputStreaming(environmentId);
  const commandId = useQuietThreadVisibleTurnItemsValue(
    streamsOutput ? thread : null,
    (rows) =>
      rows.findLast(
        ({ item, sourceThreadId }) =>
          item.type === "command_execution" && sourceThreadId === threadId,
      )?.sourceItemId ?? null,
  );
  const plan = useQuietThreadVisibleTurnItemsValue(thread, (rows) => {
    const item = rows.findLast(
      ({ item }) => item.type === "proposed_plan" || item.type === "todo_list",
    )?.item;
    return item?.type === "proposed_plan" || item?.type === "todo_list" ? item : null;
  });
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const canReadTerminal = useEnvironmentScope(environmentId, AuthTerminalReadScope);
  const canOperateOrchestration = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canOperatePreview = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  const previewState = useThreadPreviewState(canOperatePreview ? thread : null);
  const previewAvailable = canOperatePreview && isPreviewAvailableFor(environmentId);
  const hasPreview =
    previewAvailable &&
    Object.values(previewState.sessions).some((session) => session.navStatus._tag !== "Idle");
  const canReadFiles = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const threadWorkspace = useThreadWorkspace(thread);
  const workspaceProject = useProject(project);
  const draftWorktree = useComposerDraftStore((state) =>
    draftId === undefined ? null : state.getDraftSession(draftId)?.worktreePath,
  );
  const terminalSession = useKnownTerminalSessions({
    environmentId: tab?.terminalTabId ? environmentId : null,
    threadId: tab?.terminalTabId ? threadId : null,
  })?.find((session) => session.target.terminalId === tab?.terminalTabId);
  const nativeAgent = tab?.terminalTabId ? readNativeTerminalId(tab.terminalTabId) : null;
  const nativeProviderAvailable = useAtomValue(
    environmentServerConfigsAtom,
    (configs) =>
      nativeAgent !== null &&
      configs
        .get(environmentId)
        ?.providers.filter((provider) =>
          nativeAgentMatchesProvider(
            nativeAgent.agent,
            provider,
            terminalSession?.state.summary?.nativeModelSelection?.instanceId,
          ),
        ).length === 1,
  );
  const worktreePath =
    threadWorkspace?.worktreePath ??
    terminalSession?.state.summary?.worktreePath ??
    draftWorktree ??
    null;
  const launchCwd =
    terminalSession?.state.summary?.cwd ?? worktreePath ?? workspaceProject?.workspaceRoot;
  const terminalFailed =
    tab?.nativeLaunchFailed === true || terminalSession?.state.status === "error";
  const canRetryNative =
    nativeAgent !== null &&
    !terminalSession?.state.summary?.nativeSessionHandoffPending &&
    (terminalFailed || terminalSession?.state.status === "exited");
  const terminalPaneLabel = nativeAgent
    ? NATIVE_TERMINAL_AGENTS[nativeAgent.agent].label
    : m(WORKSPACE_SPLIT_PANES.terminal.label);
  const standaloneTerminal = kind === "terminal" && tab?.terminalTabId !== undefined;
  const terminalStopped = terminalFailed || terminalSession?.state.status === "exited";
  const conversationMissing =
    terminalSession?.state.summary?.nativeConversationMissing === true && !terminalFailed;
  const terminalHeaderHidden =
    agentInTab || (standaloneTerminal && (zoomed || shownPanes.length === 1));
  const nativeActionInput =
    canOperateTerminal && tab?.terminalTabId && launchCwd && canRetryNative
      ? ({
          threadId,
          terminalId: tab.terminalTabId,
          cwd: launchCwd,
          worktreePath,
          nativeAgentAction: "retry",
          ...(tab.nativeLaunchSelection === undefined
            ? {}
            : { nativeModelSelection: tab.nativeLaunchSelection }),
        } as const)
      : null;
  const workspaceRevision = useWorkspaceMutationId(thread);
  const changedFiles = useChangesFileCount({
    thread,
    cwd: canReadFiles ? (worktreePath ?? workspaceProject?.workspaceRoot) : undefined,
    project: workspaceProject,
    worktreePath,
    workspaceRevision,
  });
  const available: SplitPaneKind[] = [
    ...(canOperateTerminal ? ["terminal" as const] : []),
    ...(canReadFiles && (draftId === undefined || workspaceProject != null)
      ? ["changes" as const, "files" as const, "ready" as const]
      : []),
    ...(previewAvailable ? ["preview" as const] : []),
    ...(commandId ? ["output" as const] : []),
    ...(plan ? ["plan" as const] : []),
  ];
  const navigateToTab = (nextTab: WorkspaceTab, replace = false) => {
    void navigate({
      ...workspaceTabRoute(nextTab),
      replace,
    });
  };
  const changeTab = (update: (tab: WorkspaceTab) => WorkspaceTab) => {
    const store = workspaceLayoutStore.getState();
    const previous = findWorkspaceTab(store.layout, project, active);
    store.updateLayout((current) => updateWorkspaceTab(current, project, active, update));
    const { layout: current } = workspaceLayoutStore.getState();
    const next = findWorkspaceTab(current, project, active);
    const selected = current.spaces.find(
      (candidate) => scopedProjectKey(candidate.project) === key,
    )?.activeTab;
    if (
      !next ||
      previous?.focusedPane === next.focusedPane ||
      current.activeSpace !== key ||
      selected !== active ||
      background
    )
      return;
    const address = scopedThreadKey(workspaceTabFocus(next).address);
    if (
      address !== scopedThreadKey(addressThread) ||
      (previous && address !== scopedThreadKey(workspaceTabFocus(previous).address))
    ) {
      navigateToTab(next, true);
    }
  };
  const focusPane = (paneId: string) => {
    if (agentInTab) return;
    changeTab((value) =>
      value.focusedPane === paneId ? value : { ...value, focusedPane: paneId },
    );
  };
  const presentPane = (id: string) => {
    const current = findWorkspaceTab(workspaceLayoutStore.getState().layout, project, active);
    if (!current?.panes[id]) return;
    if (!paneIds(workspaceDisplayTree(current, dockWidth, panelKind)).includes(id)) {
      closeOpenPopups();
      setSheet({ tab: active, pane: id });
      focusPane(id);
    } else if (id === "beside" && paneRegion && !paneRegion.contains(view.document.activeElement)) {
      paneRegion.focus({ preventScroll: true });
    }
  };
  const present = useStableCallback(presentPane);
  const presentBeside = () => presentPane("beside");
  const focusPaneDirection = useStableCallback((direction: PaneDirection) => {
    const from = paneKey;
    const history = paneNeighbors.current;
    const next = neighborPane(
      displayRoot,
      from,
      direction,
      history.get(`${active}:${from}:${direction}`),
    );
    if (next === null) {
      const owner = getTerminalFocusOwner(view.document);
      const drawer = selectThreadTerminalUiState(
        useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
        thread,
      );
      if (from !== "chat" || !drawer.terminalOpen || zoomed) return false;
      if (direction === "down" && owner !== "drawer") {
        focusActiveDrawerTerminal(thread);
        return true;
      }
      if (direction === "up" && owner === "drawer") {
        chatRegion.current
          ?.querySelector<HTMLElement>('[data-testid="composer-editor"]')
          ?.focus({ preventScroll: true });
        return true;
      }
      return false;
    }
    history.set(`${active}:${next}:${oppositePaneDirection[direction]}`, from);
    if (agentInTab) return false;
    focusPane(next);
    view.requestAnimationFrame(() => {
      const pane = Array.from(
        workspacePanel.current?.querySelectorAll<HTMLElement>("[data-workspace-pane]") ?? [],
      ).find((pane) => pane.dataset.workspacePane === next);
      const content = tab?.panes[next];
      if (next === "chat" && mainTerminalId) {
        focusTerminal(thread, mainTerminalId);
      } else if (content?.kind === "chat") {
        (pane?.querySelector<HTMLElement>('[data-testid="composer-editor"]') ?? pane)?.focus({
          preventScroll: true,
        });
      } else if (content?.kind === "terminal" && tabPane?.terminalId && !selectedSurface) {
        focusTerminal(thread, tabPane.terminalId);
      } else if (selectedSurface?.kind === "terminal" && next === "beside") {
        focusActivePanelTerminal(thread);
      } else {
        pane?.focus({ preventScroll: true });
      }
    });
    return true;
  });
  const openSplit = (next: SplitPaneKind) => {
    changeTab((value) =>
      value.panes.beside?.kind === next
        ? value
        : setWorkspaceSecondPane(value, {
            kind: next,
            thread,
            ...(next === "output" && commandId ? { itemId: commandId } : {}),
          }),
    );
    presentBeside();
  };
  const zoom = useStableCallback(() => {
    if (tabPane ? !besideDocked : dockWidth === 0) return false;
    if (!tabPane) {
      useRightPanelStore.getState().show(thread, true);
      const current = findWorkspaceTab(workspaceLayoutStore.getState().layout, project, active);
      if (
        !current ||
        !paneIds(workspaceDisplayTree(current, dockWidth, panelKind)).includes("beside")
      )
        return true;
    }
    changeTab((value) =>
      value.panes.beside
        ? { ...value, focusedPane: value.zoomed ? "chat" : "beside", zoomed: !value.zoomed }
        : value,
    );
    if (zoomed) queueMicrotask(() => chatRegion.current?.focus({ preventScroll: true }));
    return true;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for user opens from links, shortcuts, and the palette
  useLayoutEffect(() => {
    if (background) return;
    const stopPanel = useRightPanelStore.subscribe((next, previous) => {
      if (
        !isOpeningPanelInPlace() &&
        next.userActionRevisionByThreadKey[active] !==
          previous.userActionRevisionByThreadKey[active] &&
        next.closeRevisionByThreadKey[active] === previous.closeRevisionByThreadKey[active] &&
        next.byThreadKey[active]?.isOpen
      )
        present("beside");
    });
    const stopWorkspace = workspaceLayoutStore.subscribe((next, previous) => {
      const request = next.paneRequest;
      if (request && request !== previous.paneRequest && request.tabId === active) {
        if (!request.zoom || !zoom()) present(request.paneId);
      }
    });
    return () => {
      stopPanel();
      stopWorkspace();
    };
  }, [active, background, present, zoom]);
  const closeExtraPane = (paneId: string) => {
    changeTab((value) => {
      const remaining = removePane(value.root, paneId);
      if (remaining === null) return value;
      const panes = { ...value.panes };
      delete panes[paneId];
      return {
        ...value,
        root: remaining,
        panes,
        zoomed: false,
        focusedPane: "chat",
      };
    });
    queueMicrotask(() => chatRegion.current?.focus({ preventScroll: true }));
  };
  const closeSplit = () => {
    if (!tabPane || kind === null) return;
    changeTab((value) => {
      if (!agentInTab) return setWorkspaceSecondPane(value, tabPane);
      const { terminalTabId: _terminal, ...chat } = value;
      return { ...chat, focusedPane: "chat" };
    });
    if (mainTerminalId) {
      view?.requestAnimationFrame(() => focusTerminal(thread, mainTerminalId));
      return;
    }
    if (kind !== "plan" && kind !== "output") useRightPanelStore.getState().close(thread);
    view?.requestAnimationFrame(() => {
      const chat = chatRegion.current;
      (chat?.querySelector<HTMLElement>('[data-testid="composer-editor"]') ?? chat)?.focus({
        preventScroll: true,
      });
    });
  };
  const canAdoptNative =
    nativeProviderAvailable &&
    canOperateOrchestration &&
    terminalSession?.state.summary?.nativeSessionAvailable === true &&
    terminalSession.state.status !== "error";
  const switchToFox = async () => {
    if (returningToFox) return;
    setReturningToFox(true);
    const work = async () => {
      const programId = mainTerminalId ?? tabPane?.terminalId;
      if (programId === AGENT_TERMINAL_ID) {
        if (!(await returnToFox(thread))) return;
        if (agentInTab) closeSplit();
        else changeTab(({ terminalTabId: _terminal, ...chat }) => chat);
      } else if (draftId !== undefined && programId && canAdoptNative) {
        if (!(await confirmNativeReturn(thread, programId))) return;
        const adopted = await adoptNative({
          environmentId,
          input: { threadId, terminalId: programId, projectId },
        });
        if (adopted._tag !== "Success") return;
        const next = { environmentId, threadId: adopted.value.threadId };
        const drafts = useComposerDraftStore.getState();
        drafts.markDraftThreadPromoting(draftId, next);
        drafts.finalizePromotedDraftThread(draftId);
      }
    };
    await work().finally(() => setReturningToFox(false));
  };
  const nativeControls = (
    <>
      {nativeActionInput || (agentTab && terminalStopped) ? (
        <Button
          size="xs"
          variant="ghost"
          onClick={async () => {
            if (nativeActionInput) {
              const result = await resumeTerminal({ environmentId, input: nativeActionInput });
              if (result._tag === "Success" && tab?.nativeLaunchFailed) {
                changeTab(
                  ({ nativeLaunchFailed: _failed, nativeLaunchSelection: _selection, ...value }) =>
                    value,
                );
              }
            } else if (await returnToFox(thread)) {
              await continueInTerminal(thread);
            }
          }}
        >
          {conversationMissing ? gt`Start again` : gt`Try again`}
        </Button>
      ) : null}
      {terminalStopped && (nativeAgent || agentTab) ? (
        <Button
          size="xs"
          variant="ghost"
          onClick={() => {
            if (agentTab) void switchToFox();
            else
              void tabLaunch.openChat(
                terminalSession?.state.summary?.nativeModelSelection ?? tab?.nativeLaunchSelection,
              );
          }}
        >
          {gt`Open a chat instead`}
        </Button>
      ) : null}

      {canOperateTerminal && ((agentTab && !terminalStopped) || canAdoptNative) ? (
        <Button
          size="xs"
          variant="ghost"
          disabled={returningToFox}
          onClick={() => void switchToFox()}
        >
          {gt`Continue in Fox view`}
        </Button>
      ) : null}
    </>
  );
  const stoppedNote =
    terminalStopped && (nativeAgent || agentTab) ? (
      <p role="status" className="shrink-0 px-3 py-1 text-xs text-muted-foreground">
        {terminalFailed
          ? gt`The program could not start.`
          : conversationMissing
            ? gt`Fox could not find this conversation.`
            : gt`The program exited.`}
      </p>
    ) : null;
  const closePane = async () => {
    const terminalId = tabPane?.terminalId;
    if (terminalId === AGENT_TERMINAL_ID) {
      await switchToFox();
      return;
    }
    if (kind !== "terminal" || !terminalId || !view) {
      closeSplit();
      return;
    }
    if (
      !(await confirmTerminalClose(
        [m(WORKSPACE_SPLIT_PANES.terminal.label)],
        view,
        readTerminalRunState(thread, terminalId) === "busy",
      ))
    )
      return;
    const current = findWorkspaceTab(workspaceLayoutStore.getState().layout, project, active);
    if (current?.panes.beside !== tabPane) return;
    terminalActions.closeTerminals(
      thread,
      [terminalId],
      () =>
        changeTab((value) => {
          if (value.panes.beside !== tabPane) return value;
          const { terminalId: _closed, ...rest } = setWorkspaceSecondPane(value, tabPane);
          if (rest.terminalTabId !== terminalId) return rest;
          const { terminalTabId: _agent, ...chat } = rest;
          return chat;
        }),
      {
        restore: () => {
          changeTab((value) =>
            value.panes.beside
              ? value
              : {
                  ...setWorkspaceSecondPane(value, tabPane),
                  ...(tab?.terminalTabId === undefined ? {} : { terminalTabId: tab.terminalTabId }),
                },
          );
          return (
            findWorkspaceTab(workspaceLayoutStore.getState().layout, project, active)?.panes.beside
              ?.terminalId === terminalId
          );
        },
      },
    );
  };
  const toggleCloseSplit = useStableCallback(() => {
    if (!sideVisible || !tabPane) return false;
    void closePane();
    return true;
  });
  const togglePane = (pane: SplitPaneKind) => {
    if (isPaneOpen(pane)) void closePane();
    else openSplit(pane);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- handles Escape after widgets in the pane, including portal content
  useLayoutEffect(() => {
    if (background || sheetPane) return;
    return registerCommands(
      {},
      {
        view,
        onKeyDown: (event) => {
          if (
            event.key !== "Escape" ||
            event.isComposing ||
            event.repeat ||
            !(event.target instanceof Node)
          )
            return false;
          if (
            isCommandPaletteOpen() ||
            (!paneRegion?.contains(event.target) && event.target !== chatRegion.current)
          )
            return false;
          if (!toggleCloseSplit()) return false;
          event.preventDefault();
        },
      },
    );
  }, [background, chatRegion, paneRegion, sheetPane, toggleCloseSplit, view]);
  const rememberTerminal = (terminalId: string) =>
    changeTab((value) => {
      const beside = value.panes.beside;
      return beside?.kind !== "terminal" || beside.terminalId === terminalId
        ? value
        : { ...value, terminalId, panes: { ...value.panes, beside: { ...beside, terminalId } } };
    });
  const showAgentTerminal = (terminalId: string) => {
    changeTab((value) => ({ ...value, terminalTabId: terminalId }));
    focusTerminal(thread, terminalId);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronizes the saved layout with the route opened by links, history and notifications.
  useLayoutEffect(() => {
    const { initialize, updateLayout } = workspaceLayoutStore.getState();
    const ref = { environmentId, threadId };
    const spaceRef = { environmentId, projectId };
    if (!workspaceLayoutStore.getState().initialized) {
      const open = useThreadPopoutStore.getState().popouts.flatMap(({ threadRef }) => {
        const shell = readThreadShell(threadRef);
        return shell
          ? [
              {
                project: { environmentId: threadRef.environmentId, projectId: shell.projectId },
                thread: threadRef,
              },
            ]
          : [];
      });
      initialize([
        ...open,
        { project: spaceRef, thread: ref, ...(draftId === undefined ? {} : { draftId }) },
      ]);
    }
    updateLayout((current) => {
      const opened = updateWorkspaceTab(
        openWorkspaceTab(current, spaceRef, ref, draftId),
        spaceRef,
        scopedThreadKey(ref),
        restoreRequestedWorkspacePanel,
      );
      return preservePaneFocus
        ? opened
        : updateWorkspaceTab(opened, spaceRef, scopedThreadKey(ref), (value) =>
            value.focusedPane === "chat" || value.focusedPane === "beside"
              ? value
              : { ...value, focusedPane: "chat" },
          );
    });
  }, [environmentId, projectId, threadId, draftId, preservePaneFocus]);

  const select = ({ id }: WorkspaceTab) => {
    if (id === active) {
      leaveOpenPage();
      const current = findWorkspaceTab(workspaceLayoutStore.getState().layout, project, id);
      if (current) focusPane(workspaceTabFocus(current).paneId);
      return;
    }
    workspaceLayoutStore.getState().updateLayout((layout) => {
      const target = layout.spaces.find((space) => space.tabs.some((tab) => tab.id === id));
      const tab = target?.tabs.find((candidate) => candidate.id === id);
      return target && tab
        ? openWorkspaceTab(layout, target.project, tab.thread, tab.draftId)
        : layout;
    });
    const current = workspaceLayoutStore.getState().layout;
    const nextTab = current.spaces
      .find((space) => scopedProjectKey(space.project) === current.activeSpace)
      ?.tabs.find((tab) => tab.id === id);
    if (!nextTab) return;
    const pane = nextTab.panes[workspaceTabFocus(nextTab).paneId];
    if (nextTab.terminalTabId === AGENT_TERMINAL_ID) {
      focusTerminalOnNavigation(nextTab.thread, AGENT_TERMINAL_ID);
    } else if (nextTab.terminalTabId && pane?.kind === "terminal" && pane.terminalId) {
      const surface = selectActiveRightPanelSurface(
        useRightPanelStore.getState().byThreadKey,
        nextTab.thread,
      );
      focusTerminalOnNavigation(
        nextTab.thread,
        surface?.kind === "terminal" ? surface.activeTerminalId : pane.terminalId,
      );
    }
    navigateToTab(nextTab);
  };
  const navigateAfterClose = (current: WorkspaceLayout, replace = false) => {
    const remaining =
      current.spaces.find(
        (candidate) => scopedProjectKey(candidate.project) === key && candidate.activeTab !== null,
      ) ?? current.spaces.findLast((candidate) => candidate.activeTab !== null);
    const nextTab = remaining?.tabs.find((candidate) => candidate.id === remaining.activeTab);
    if (nextTab) {
      if (replace) navigateToTab(nextTab, true);
      else select(nextTab);
    } else {
      void navigate({ to: "/", state: { workspaceEmpty: true }, replace });
    }
  };
  const reconcileRemoteClose = useStableCallback(
    (current: WorkspaceLayout, previous: WorkspaceLayout) => {
      if (
        !background &&
        findWorkspaceTab(previous, project, active) &&
        !findWorkspaceTab(current, project, active)
      ) {
        navigateAfterClose(current, true);
      }
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a separate window can remove the tab backing this route
  useLayoutEffect(
    () =>
      workspaceLayoutStore.subscribe((current, previous) => {
        if (current.storageRevision !== previous.storageRevision) {
          reconcileRemoteClose(current.layout, previous.layout);
        }
      }),
    [reconcileRemoteClose],
  );

  const closeTabs = (tabIds: readonly string[], eligible?: (tab: WorkspaceTab) => boolean) => {
    if (tabIds.length === 0) return;
    const store = workspaceLayoutStore.getState();
    let closedActiveTab = false;
    store.updateLayout((current) => {
      const closing = tabIds.filter((id) => {
        const tab = findWorkspaceTab(current, project, id);
        return tab !== undefined && (eligible === undefined || eligible(tab));
      });
      closedActiveTab = closing.includes(active);
      return closeWorkspaceTabs(current, project, closing);
    });
    if (closedActiveTab) navigateAfterClose(workspaceLayoutStore.getState().layout);
  };
  const close = (tab: WorkspaceTab) => closeTabs([tab.id]);
  const unusedTabTarget = (tab: WorkspaceTab) => {
    const { draftId, terminalTabId, thread } = tab;
    if (
      draftId === undefined ||
      terminalTabId === undefined ||
      readTerminalRunState(thread, terminalTabId) !== "unknown" ||
      Object.entries(tab.panes).some(
        ([id, pane]) =>
          id !== "chat" &&
          (pane.kind !== "terminal" ||
            pane.terminalId !== terminalTabId ||
            scopedThreadKey(pane.thread) !== tab.id),
      ) ||
      composerDraftHasUserContent(useComposerDraftStore.getState().getComposerDraft(draftId))
    ) {
      return null;
    }
    return {
      environmentId: thread.environmentId,
      input: { threadId: thread.threadId, terminalId: terminalTabId, checkUnused: true },
    };
  };
  const closeUnused = async () => {
    const store = workspaceLayoutStore.getState();
    const tabs =
      store.layout.spaces.find((space) => scopedProjectKey(space.project) === key)?.tabs ?? [];
    const checked = await Promise.all(
      tabs.map(async (tab) => {
        const target = unusedTabTarget(tab);
        if (!target) return null;
        const result = await recheckTerminalTab(target);
        return result._tag === "Success" && result.value.unused ? tab : null;
      }),
    );
    const unused = new Set(checked.filter((tab) => tab !== null));
    closeTabs(
      Array.from(unused, (tab) => tab.id),
      (tab) => unused.has(tab) && unusedTabTarget(tab) !== null,
    );
  };
  const preferenceKey = (target: WorkspaceTab) =>
    workspaceTargetKey(
      target.thread,
      target.terminalTabId === AGENT_TERMINAL_ID ? undefined : target.terminalTabId,
    );
  const previousTabVisit = useRef<{ tab: WorkspaceTab; key: string } | null>(null);
  const visitTab = useStableCallback((visited: WorkspaceTab | undefined, paused: boolean) => {
    if (paused) return;
    const nextKey = visited ? preferenceKey(visited) : null;
    const previous = previousTabVisit.current;
    if (previous?.key === nextKey) return;
    previousTabVisit.current = visited && nextKey ? { tab: visited, key: nextKey } : null;
    if (
      previous &&
      unreadTabs.includes(previous.key) &&
      previous.tab.draftId === undefined &&
      (previous.tab.terminalTabId === undefined || previous.tab.terminalTabId === AGENT_TERMINAL_ID)
    ) {
      markThreadUnread(previous.tab.thread);
    }
    if (nextKey !== null && unreadTabs.includes(nextKey)) {
      setUnreadTabs((keys) => keys.filter((key) => key !== nextKey));
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- entering and leaving a tab updates unread state
  useLayoutEffect(() => visitTab(savedTab, background), [background, savedTab, visitTab]);

  const closeOthers = async (target: WorkspaceTab) => {
    const current = workspaceLayoutStore
      .getState()
      .layout.spaces.find((candidate) => scopedProjectKey(candidate.project) === key);
    const others = current?.tabs.filter((candidate) => candidate.id !== target.id) ?? [];
    const terminals = others.flatMap((candidate) => {
      const terminalId = candidate.terminalTabId;
      if (
        terminalId === undefined ||
        !readEnvironmentScope(candidate.thread.environmentId, AuthTerminalOperateScope)
      )
        return [];
      const state = readTerminalRunState(candidate.thread, terminalId);
      return state === "busy" || state === "idle" ? [{ candidate, terminalId, state }] : [];
    });
    const busy = terminals.filter(({ state }) => state === "busy");
    const labels = await Promise.all(
      busy.map(async ({ candidate, terminalId }) => {
        const result = await recheckTerminalTab({
          environmentId: candidate.thread.environmentId,
          input: { threadId: candidate.thread.threadId, terminalId },
        });
        return result._tag === "Success" && result.value.title ? result.value.title : gt`Terminal`;
      }),
    );
    const first = labels[0];
    if (
      first !== undefined &&
      (!view || !(await confirmTerminalClose([first, ...labels.slice(1)], view, true)))
    )
      return;
    const store = workspaceLayoutStore.getState();
    const latest = store.layout.spaces.find(
      (candidate) => scopedProjectKey(candidate.project) === key,
    );
    if (!latest?.tabs.some((candidate) => candidate.id === target.id)) return;
    const toClose = new Set(others.filter((candidate) => latest.tabs.includes(candidate)));
    const approvedBusy = new Set(busy.map(({ candidate }) => candidate));
    for (const { candidate, terminalId } of terminals) {
      if (
        !approvedBusy.has(candidate) &&
        readTerminalRunState(candidate.thread, terminalId) === "busy"
      ) {
        toClose.delete(candidate);
      }
    }
    if (toClose.size === 0) return;
    if ([...toClose].some((candidate) => candidate.id === active)) select(target);
    closeTabs(
      [...toClose].map(({ id }) => id),
      (candidate) => toClose.has(candidate),
    );
    for (const { candidate, terminalId } of terminals) {
      if (
        toClose.has(candidate) &&
        readTerminalRunState(candidate.thread, terminalId) !== "unknown"
      ) {
        terminalActions.closeTerminals(candidate.thread, [terminalId], () => {}, { undo: false });
      }
    }
  };

  const tabActions = (target: WorkspaceTab): WorkspaceTabActions => {
    const terminalId =
      target.terminalTabId === AGENT_TERMINAL_ID ? undefined : target.terminalTabId;
    const targetKey = preferenceKey(target);
    const muted = mutedTabs.includes(targetKey);
    const enabled = (command: WorkspaceTabCommand) => {
      switch (command) {
        case "workspace.renameTab":
          return terminalId
            ? canOperateTerminal
            : target.draftId !== undefined || canOperateOrchestration;
        case "workspace.closeOtherTabs":
          return (space?.tabs.length ?? 0) > 1;
        case "workspace.closeUnusedTabs":
          return terminalId !== undefined && canReadTerminal;
        default:
          return true;
      }
    };
    return {
      muted,
      unread: unreadTabs.includes(targetKey),
      renaming: renamingTab === target.id,
      enabled,
      run: (command) => {
        if (!enabled(command)) return;
        switch (command) {
          case "workspace.renameTab":
            setRenamingTab(target.id);
            break;
          case "workspace.markTabUnread":
            setUnreadTabs((keys) => (keys.includes(targetKey) ? keys : [...keys, targetKey]));
            if (target.id !== active && terminalId === undefined && target.draftId === undefined) {
              markThreadUnread(target.thread);
            }
            break;
          case "workspace.muteTab":
            setMutedTabs((keys) =>
              keys.includes(targetKey)
                ? keys.filter((key) => key !== targetKey)
                : [...keys, targetKey],
            );
            break;
          case "workspace.closeTab":
            close(target);
            break;
          case "workspace.closeOtherTabs":
            void closeOthers(target);
            break;
          case "workspace.closeUnusedTabs":
            void closeUnused();
            break;
        }
      },
      finishRename: (name) => {
        setRenamingTab(null);
        if (name === null) return;
        const title = name.trim().slice(0, 128).trim();
        if (terminalId !== undefined) {
          void renameTerminalCommand({
            environmentId: target.thread.environmentId,
            input: {
              threadId: target.thread.threadId,
              terminalId,
              name: title.slice(0, 64).trim() || null,
            },
          });
        } else if (target.draftId !== undefined) {
          workspaceLayoutStore.getState().updateLayout((layout) =>
            updateWorkspaceTab(layout, project, target.id, (tab) => ({
              ...tab,
              draftTitle: title,
            })),
          );
        } else if (title) {
          void updateThreadMetadata({
            environmentId: target.thread.environmentId,
            input: { threadId: target.thread.threadId, title },
          });
        }
      },
    };
  };
  const runTabCommand = useStableCallback((command: WorkspaceTabCommand, event: KeyboardEvent) => {
    if (!savedTab || (event.isTrusted && isCommandPaletteOpen())) return false;
    const actions = tabActions(savedTab);
    if (!actions.enabled(command) || blockConfirmationShortcut(event)) return false;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) actions.run(command);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- active workspace owns its tab commands
  useLayoutEffect(
    () =>
      background
        ? undefined
        : registerCommands(
            Object.fromEntries(
              WORKSPACE_TAB_COMMANDS.map((command) => [
                command,
                (event: KeyboardEvent) => runTabCommand(command, event),
              ]),
            ),
          ),
    [background, runTabCommand],
  );

  const reopen = () => {
    const tab = reopenLastWorkspaceTab();
    if (tab) select(tab);
  };
  const launchTerminalInPane = (split: boolean, direction?: SplitDirection) => {
    const panels = useRightPanelStore.getState();
    const surface = selectActiveRightPanelSurface(panels.byThreadKey, thread);
    if (surface?.kind !== "terminal") return;
    const launched = terminalActions.launchTerminal({
      place: (terminalId) => {
        if (split) panels.splitTerminal(thread, surface.id, terminalId, direction);
        else panels.openTerminal(thread, terminalId);
      },
      startIn: surface.activeTerminalId,
    });
    if (launched) {
      focusTerminal(thread, launched.terminalId);
      void launched.result;
    }
  };
  const clearPrefix = useStableCallback(() => {
    prefixArmedAt.current = null;
    view.clearTimeout(prefixTimer.current);
    setPrefixHint(null);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel the pending keyboard sequence when leaving the pane or changing tabs
  useLayoutEffect(() => {
    if (background || terminalPrefixKey === "off" || !active) return;
    view.addEventListener("pointerdown", clearPrefix, true);
    view.addEventListener("focusin", clearPrefix);
    view.addEventListener("blur", clearPrefix);
    return () => {
      view.removeEventListener("pointerdown", clearPrefix, true);
      view.removeEventListener("focusin", clearPrefix);
      view.removeEventListener("blur", clearPrefix);
      clearPrefix();
    };
  }, [view, active, background, terminalPrefixKey, clearPrefix]);

  const handleTabShortcut = useStableCallback((event: KeyboardEvent) => {
    if (!space || !tab || isCommandPaletteOpen()) return false;
    const focus = readFocusContext(event);
    const target = view.document.activeElement;
    const owner = getTerminalFocusOwner(view.document);
    if (
      focus.terminalFocus &&
      owner &&
      target &&
      (!focus.editableFocus || target.classList.contains("t3-ghostty-input")) &&
      workspacePanel.current?.contains(target)
    ) {
      const prefix = resolveWorkspacePrefix(
        terminalPrefixKey,
        prefixArmedAt.current,
        event,
        event.timeStamp,
      );
      prefixArmedAt.current = prefix.armedAt;
      if (prefix.action !== null) {
        if (blockConfirmationShortcut(event)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (prefix.action === "ignore") return;
        const hintHost = target.closest<HTMLElement>("[data-pane]");
        if (prefix.action === "prefix") {
          view.clearTimeout(prefixTimer.current);
          if (hintHost)
            prefixTimer.current = view.setTimeout(
              () => setPrefixHint(hintHost),
              WORKSPACE_PREFIX_HINT_DELAY,
            );
          return;
        }
        if (prefix.action === "hints") {
          view.clearTimeout(prefixTimer.current);
          setPrefixHint(hintHost);
          return;
        }
        clearPrefix();
        const focused = readFocusedTerminal(target);
        const terminal = focused && terminalViewportActions(focused.threadRef, focused.terminalId);
        const index = space.tabs.findIndex(({ id }) => id === tab.id);
        switch (prefix.action) {
          case "new":
            newTabButton.current?.click();
            break;
          case "split":
          case "split-right":
          case "split-down":
            if (owner === "right-panel")
              launchTerminalInPane(
                true,
                prefix.action === "split-down" ? "vertical" : "horizontal",
              );
            else
              runTerminalAction(
                active,
                prefix.action === "split-down" ? "terminal.splitVertical" : "terminal.split",
                owner,
              );
            break;
          case "next":
          case "previous": {
            const step = prefix.action === "next" ? 1 : -1;
            const next = space.tabs[(index + step + space.tabs.length) % space.tabs.length];
            if (next && next.id !== tab.id) select(next);
            break;
          }
          case "close":
            close(tab);
            break;
          case "copy":
            terminal?.copyMode();
            break;
          case "send-prefix":
            terminal?.sendPrefix(terminalPrefixKey === "ctrl-b" ? "\u0002" : "\u0000");
            break;
          case "left":
          case "right":
          case "up":
          case "down": {
            const commands: Record<PaneDirection, TerminalKeybindingCommand> = {
              left: "terminal.focusLeft",
              right: "terminal.focusRight",
              up: "terminal.focusUp",
              down: "terminal.focusDown",
            };
            if (agentInTab) focusPaneDirection(prefix.action);
            else runTerminalAction(active, commands[prefix.action], owner);
            break;
          }
          case "zoom": {
            const drawer = selectThreadTerminalUiState(
              useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
              thread,
            );
            const inner =
              owner === "drawer"
                ? drawer.terminalGroups.find(({ id }) => id === drawer.activeTerminalGroupId)
                : selectedSurface?.kind === "terminal"
                  ? selectedSurface
                  : undefined;
            if (inner && inner.terminalIds.length > 1) {
              runTerminalAction(active, "terminal.zoom", owner);
            } else {
              zoom();
            }
            break;
          }
          case "rename":
            if (savedTab) tabActions(savedTab).run("workspace.renameTab");
            break;
          case "cancel":
            break;
          default: {
            const next = space.tabs[Number(prefix.action) - 1];
            if (next && next.id !== tab.id) select(next);
          }
        }
        return;
      }
    } else if (prefixArmedAt.current !== null) {
      clearPrefix();
    }
    const action = resolveWorkspaceShortcut(
      event,
      appAtomRegistry.get(primaryServerKeybindingsAtom),
      {
        ...focus,
        previewOpen: sideVisible && kind === "preview",
        rightPanelOpen: sideVisible && kind !== null,
        draftThreadRoute: draftId !== undefined,
        terminalOpen:
          (sideVisible && kind === "terminal") ||
          selectThreadTerminalUiState(
            useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
            thread,
          ).terminalOpen,
      },
    );
    if (action === null || action.kind === "new") return false;
    const index = space.tabs.findIndex(({ id }) => id === tab.id);
    const next =
      action.kind === "jump"
        ? space.tabs[action.index]
        : action.kind === "cycle"
          ? space.tabs[(index + action.step + space.tabs.length) % space.tabs.length]
          : tab;
    if (!next) return false;
    if (blockMediaDialogNavigation(event) || blockConfirmationShortcut(event)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (action.kind === "close") {
      if (!event.repeat) close(tab);
    } else if (next !== tab) {
      select(next);
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scopes these commands to the mounted workspace
  useLayoutEffect(
    () =>
      background
        ? undefined
        : registerCommands(
            {
              "workspace.split": (event) => {
                if (!splitButton.current) return false;
                event.preventDefault();
                event.stopPropagation();
                if (!event.repeat) splitButton.current.click();
              },
              "rightPanel.close": (event) => {
                if (event.repeat || !toggleCloseSplit()) return false;
                event.preventDefault();
                event.stopPropagation();
              },
              "rightPanel.toggleMaximized": (event) => {
                if (event.repeat || !zoom()) return false;
                event.preventDefault();
                event.stopPropagation();
              },
            },
            { capture: true, onKeyDown: handleTabShortcut },
          ),
    [background, handleTabShortcut, toggleCloseSplit, zoom],
  );

  const limitsForDivider = (divider: PaneDivider): SplitResizeLimits | undefined => {
    if (divider.direction !== "horizontal") return undefined;
    const split = workspacePaneSplit(displayRoot, divider.path);
    if (typeof split === "string") return undefined;
    const space = width * divider.area.width;
    const min = minimumWorkspacePaneWidth(split.first);
    const max = Math.max(min, space - minimumWorkspacePaneWidth(split.second));
    const ownPanel =
      side !== undefined &&
      shownPanes.includes(side) &&
      divider.path === workspaceSplitPath(displayRoot, "chat", side);
    return ownPanel
      ? {
          min,
          max,
          collapseAtEnd: side === "beside" ? () => void closePane() : () => closeExtraPane(side),
        }
      : { min, max };
  };

  const resizeSplit = (divider: PaneDivider, ratio: number | "reset") => {
    const split = workspacePaneSplit(displayRoot, divider.path);
    if (typeof split === "string") return;
    const first = paneIds(split.first)[0]!;
    const second = paneIds(split.second)[0]!;
    const rememberWidth =
      side !== undefined &&
      divider.direction === "horizontal" &&
      divider.path === workspaceSplitPath(displayRoot, "chat", side);
    changeTab((value) => {
      if (rememberWidth) {
        const storedKind = value.panes[side]?.kind;
        if (!storedKind) return value;
        const kind = storedKind === "panel" ? (panelKind ?? storedKind) : storedKind;
        if (ratio === "reset") {
          const paneWidths = { ...value.paneWidths };
          const paneRatios = { ...value.paneRatios };
          delete paneWidths[kind];
          delete paneRatios[kind];
          delete paneRatios[storedKind];
          return {
            ...value,
            paneWidths,
            paneRatios,
            root: setSplitRatio(value.root, workspaceSplitPath(value.root, first, second), 0.5),
          };
        }
        const pixels = Math.round((1 - ratio) * divider.area.width * width);
        return { ...value, paneWidths: { ...value.paneWidths, [kind]: pixels } };
      }
      return {
        ...value,
        root: setSplitRatio(
          value.root,
          workspaceSplitPath(value.root, first, second),
          ratio === "reset" ? 0.5 : ratio,
        ),
      };
    });
  };

  const launchItems = (
    <>
      {tabLaunch.choices.map(({ kind, title }) => (
        <MenuItem key={kind} onClick={() => void tabLaunch.launch(kind)}>
          {title}
        </MenuItem>
      ))}
      {tabLaunch.deepSeekChat ? (
        <MenuItem onClick={() => void tabLaunch.openDeepSeekChat()}>{gt`DeepSeek`}</MenuItem>
      ) : null}
      {tabLaunch.hasWorktree ? (
        <MenuSub>
          <MenuSubTrigger>{gt`New folder copy`}</MenuSubTrigger>
          <MenuSubPopup>
            {tabLaunch.choices
              .filter(({ kind }) => kind !== "chat")
              .map(({ kind, title }) => (
                <MenuItem key={kind} onClick={() => void tabLaunch.launch(kind, true)}>
                  {title}
                </MenuItem>
              ))}
          </MenuSubPopup>
        </MenuSub>
      ) : null}
    </>
  );
  return (
    <div data-workspace-tab-container="" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <GlideScope
        root={titlebar}
        select={TAB_GLIDES}
        page={workspaceId}
        layout={`${active}|${space?.tabs.map(({ id }) => id).join("|")}`}
      />
      <div
        ref={titlebar}
        data-calm=""
        className={cn(
          "workspace-titlebar @container/title-row relative z-10 flex min-h-(--workspace-topbar-height) shrink-0 items-center gap-2 bg-sidebar whitespace-nowrap",
          isElectron && "drag-region",
        )}
      >
        {phone ? (
          <CompactWorkspaceTabs
            tabs={space?.tabs ?? []}
            tab={savedTab}
            triggerRef={newTabButton}
            canReopen={layout.closedTab !== null}
            onSelect={select}
            onClose={close}
            tabActions={savedTab ? tabActions(savedTab) : undefined}
            onReopen={reopen}
            launchItems={launchItems}
          />
        ) : (
          <WorkspaceTabs
            workspaceId={workspaceId}
            tabs={space?.tabs ?? []}
            active={active}
            canReopen={layout.closedTab !== null}
            onSelect={select}
            onClose={close}
            tabActions={tabActions}
            onReopen={reopen}
            onMove={(tab, by) =>
              workspaceLayoutStore
                .getState()
                .updateLayout((current) => moveWorkspaceTab(current, project, tab.id, by))
            }
            newTab={
              <Menu>
                <MenuTrigger
                  render={
                    <Button
                      ref={newTabButton}
                      variant="ghost"
                      size="icon-sm"
                      aria-label={gt`New tab`}
                    />
                  }
                >
                  <PlusIcon aria-hidden />
                </MenuTrigger>
                <MenuPopup align="start">{launchItems}</MenuPopup>
              </Menu>
            }
          />
        )}
        <div className="flex shrink-0 items-center gap-1 pe-2 wco:pe-(--workspace-native-controls-inset)">
          <CollapsedSidebarAttention />
          {chatInTitleRow ? (
            <div ref={setTitleMount} data-chat-header="" className="contents" />
          ) : null}
          {!agentInTab &&
          pinned !== "none" &&
          available.includes(pinned) &&
          !(pinned === "changes" && (changedFiles > 0 || isPaneOpen("changes"))) &&
          !(pinned === "plan" && plan) ? (
            <WorkspacePaneShortcut
              kind={pinned}
              label={m(WORKSPACE_SPLIT_PANES[pinned].label)}
              pressed={isPaneOpen(pinned)}
              onClick={() => togglePane(pinned)}
            />
          ) : null}
          {canReadFiles && changedFiles > 0 && !isPaneOpen("changes") ? (
            <WorkspacePaneShortcut
              kind="changes"
              label={gt`Changes ${{ count: changedFiles }}`}
              pressed={false}
              onClick={() => togglePane("changes")}
            />
          ) : null}
          {hasPreview && pinned !== "preview" ? (
            <WorkspacePaneShortcut
              kind="preview"
              label={m(WORKSPACE_SPLIT_PANES.preview.label)}
              pressed={isPaneOpen("preview")}
              onClick={() => togglePane("preview")}
            />
          ) : null}
          {plan ? (
            <WorkspacePaneShortcut
              kind="plan"
              label={m(WORKSPACE_SPLIT_PANES.plan.label)}
              pressed={isPaneOpen("plan")}
              onClick={() => togglePane("plan")}
            />
          ) : null}
          {compact &&
          tab &&
          paneIds(tab.root).some(
            (id) => id !== "chat" && id !== "beside" && !shownPanes.includes(id),
          ) ? (
            <Menu>
              <MenuTrigger render={<Button type="button" variant="ghost" size="sm" />}>
                {m(msg("Switch pane"))}
              </MenuTrigger>
              <MenuPopup align="end">
                {paneIds(tab.root).map((id) => {
                  const pane = tab.panes[id];
                  if (!pane || id === "chat" || id === "beside" || shownPanes.includes(id))
                    return null;
                  const label =
                    pane.kind === "chat"
                      ? (readThreadShell(pane.thread)?.title ?? m(msg("Chat")))
                      : m(WORKSPACE_SPLIT_PANES[pane.kind].label);
                  return (
                    <MenuItem key={id} onClick={() => presentPane(id)}>
                      {label}
                    </MenuItem>
                  );
                })}
              </MenuPopup>
            </Menu>
          ) : null}
          {terminalHeaderHidden || mainTerminalId ? nativeControls : null}
          {!agentInTab &&
          (draftId === undefined || (space?.tabs.length ?? 0) > 1) &&
          available.length > 0 ? (
            <span data-calm-reveal="">
              <SplitMenu
                available={
                  standaloneTerminal ? available.filter((pane) => pane !== "terminal") : available
                }
                isOpen={isPaneOpen}
                onSelect={togglePane}
                triggerRef={splitButton}
                terminalActions={
                  standaloneTerminal && canOperateTerminal ? (
                    <>
                      <MenuItem
                        onClick={() => launchTerminalInPane(true)}
                      >{gt`Split Terminal`}</MenuItem>
                      <MenuItem
                        onClick={() => launchTerminalInPane(false)}
                      >{gt`New Terminal`}</MenuItem>
                      {terminalHeaderHidden && zoomed ? (
                        <MenuItem onClick={() => zoom()}>{gt`Restore panel size`}</MenuItem>
                      ) : null}
                    </>
                  ) : undefined
                }
              />
            </span>
          ) : null}
        </div>
      </div>
      {space?.tabs
        .filter((other) => other.id !== active)
        .map((other) => (
          <WorkspaceTabPanel key={other.id} workspaceId={workspaceId} tabId={other.id} hidden />
        ))}
      <TabsRightPanelProvider
        titleMount={phone ? undefined : titleMount}
        workspace={
          draftId !== undefined && kind === null
            ? null
            : {
                kind,
                mount,
                detailsInPanel: detailsPane !== undefined && !terminalHeaderHidden,
                detailsExpanded,
                toggleDetails: () => setDetailsExpanded((expanded) => !expanded),
                changedFiles,
                sheet: sheetPane !== undefined,
                visible: sideVisible && kind !== null,
                reveal: () => {
                  if (!tabPane || sideVisible) return false;
                  presentBeside();
                  return true;
                },
                detailsButtonMount,
                detailsMount,
                paneActionsMount,
                paneTitleMount,
                // Without an id the pane opens a new shell, which must not replace the agent.
                terminalId:
                  tabPane?.terminalId ?? (nativeAgent === null ? undefined : tab?.terminalTabId),
                mainTerminal: mainTerminalId
                  ? { id: mainTerminalId, mount: mainTerminalMount }
                  : null,
                rememberTerminal,
                showAgentTerminal,
                focus: () => focusPane("beside"),
                focusPaneDirection,
                balanceWorkspacePanes: () => {
                  if (shownPanes.length < 2 || agentInTab) return false;
                  changeTab((value) => balanceWorkspacePanes(value, dockWidth, panelKind));
                  return true;
                },
                showOutput: (target, itemId) => {
                  changeTab((value) => {
                    const pane = value.panes.beside;
                    return pane?.kind === "output" && pane.itemId === itemId
                      ? value
                      : setWorkspaceSecondPane(value, { kind: "output", thread: target, itemId });
                  });
                  presentBeside();
                },
              }
        }
      >
        <WorkspaceTabPanel
          key={threadId}
          workspaceId={workspaceId}
          tabId={active}
          hideTab={phone}
          ref={measure}
          className="min-h-0 min-w-0 flex-1 bg-background"
        >
          {prefixHint?.isConnected
            ? createPortal(
                <div
                  role="status"
                  className="pointer-events-none absolute inset-x-2 bottom-2 z-50 rounded-md border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-sm"
                >
                  <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1">
                    {(
                      [
                        ["← ↑ ↓ → / h j k l", gt`Focus pane`],
                        ["z", m(TERMINAL_ACTIONS["terminal.zoom"].title)],
                        ["p / n / 1–9", gt`Previous, next, or numbered tab`],
                        ['s / % / "', gt`Split right or down`],
                        ["c / , / x", gt`New, rename, or close tab`],
                        ["[", gt`Copy mode`],
                        ["Esc", gt`Cancel`],
                      ] as const
                    ).map(([key, action]) => (
                      <div key={key} className="contents">
                        <dt>
                          <kbd>{key}</kbd>
                        </dt>
                        <dd>{action}</dd>
                      </div>
                    ))}
                  </dl>
                </div>,
                prefixHint,
              )
            : null}
          <PaneSplit
            layout={{ root: tab?.root ?? "chat", zoomed }}
            displayRoot={zoomed ? (tab?.root ?? "chat") : displayRoot}
            active={paneKey}
            overlay={sheetPane}
            showFocus={showPaneFocus}
            limitsForDivider={limitsForDivider}
            onResizeSplit={resizeSplit}
            renderPane={(pane) =>
              pane === "chat" ? (
                <div
                  ref={chatRegion}
                  data-workspace-pane={pane}
                  tabIndex={-1}
                  role="region"
                  aria-label={mainTerminalId ? terminalPaneLabel : m(msg("Chat"))}
                  data-focused-workspace-pane={(showPaneFocus && paneKey === pane) || undefined}
                  className="workspace-pane flex h-full min-h-0 min-w-0 flex-col"
                  onPointerDownCapture={(event) => {
                    if (event.currentTarget.contains(event.target as Node)) focusPane("chat");
                  }}
                  onFocusCapture={(event) => {
                    if (event.currentTarget.contains(event.target)) focusPane("chat");
                  }}
                >
                  {mainTerminalId ? (
                    <>
                      {stoppedNote}
                      <div ref={setMainTerminalMount} className="relative min-h-0 flex-1" />
                    </>
                  ) : null}
                  {/* The hidden chat still draws the pane and the terminal through portals. */}
                  <div className={mainTerminalId ? "hidden" : "contents"}>{children}</div>
                </div>
              ) : tab?.panes[pane]?.kind === "chat" ? (
                <WorkspacePaneDock open={sheetPane === pane} onClose={() => closeExtraPane(pane)}>
                  <div data-workspace-pane={pane} tabIndex={-1} className="min-h-0 flex-1">
                    <WorkspaceChatPane
                      thread={tab.panes[pane].thread}
                      focused={showPaneFocus && paneKey === pane}
                      back={phone && sheetPane === pane}
                      onFocusPane={() => focusPane(pane)}
                      onClose={() => closeExtraPane(pane)}
                      {...(detailsPane === pane
                        ? { detailsRef: setDetailsMount, detailsButtonRef: setDetailsButtonMount }
                        : {})}
                    >
                      {renderChat(tab.panes[pane].thread, thread)}
                    </WorkspaceChatPane>
                  </div>
                </WorkspacePaneDock>
              ) : kind !== null ? (
                <WorkspacePaneDock open={sheetPane === pane} onClose={closeSplit}>
                  <section
                    ref={setPaneRegion}
                    data-workspace-pane={pane}
                    tabIndex={-1}
                    aria-label={
                      kind === "terminal" ? terminalPaneLabel : m(WORKSPACE_SPLIT_PANES[kind].label)
                    }
                    onPointerDownCapture={() => focusPane(pane)}
                    onFocusCapture={() => focusPane(pane)}
                    data-focused-workspace-pane={(showPaneFocus && paneKey === pane) || undefined}
                    className="workspace-pane flex min-h-0 min-w-0 flex-1 flex-col border-s border-border"
                  >
                    {terminalHeaderHidden ? null : (
                      <header
                        data-calm=""
                        className="@container flex min-h-8 shrink-0 items-center gap-2 border-b border-border bg-card px-3 text-xs font-medium"
                      >
                        {kind === "terminal"
                          ? terminalPaneLabel
                          : kind !== "panel" && (kind !== "changes" || !paneTitleMount)
                            ? m(WORKSPACE_SPLIT_PANES[kind].label)
                            : null}
                        <div ref={setPaneTitleMount} className="min-w-0 flex-1 empty:hidden" />
                        {kind === "terminal" ? nativeControls : null}
                        <div
                          data-calm-reveal=""
                          className="ms-auto flex shrink-0 items-center gap-1"
                        >
                          {detailsPane === pane ? <div ref={setDetailsButtonMount} /> : null}
                          <div
                            ref={setPaneActionsMount}
                            className="flex items-center gap-1 empty:hidden"
                          />
                          {sheetPane !== pane ? (
                            <RightPanelMaximizeControl
                              maximized={zoomed}
                              onToggle={zoom}
                              shortcutLabel={null}
                            />
                          ) : null}
                          <button
                            type="button"
                            data-tour={phone && sheetPane === pane ? "pane-back" : undefined}
                            onClick={() =>
                              phone && sheetPane === pane ? closeSplit() : void closePane()
                            }
                            aria-label={
                              phone && sheetPane === pane ? undefined : m(msg("Close pane"))
                            }
                            className="grid min-h-7 min-w-7 place-items-center rounded-sm text-muted-foreground hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                          >
                            {phone && sheetPane === pane ? (
                              <span className="flex items-center gap-1">
                                <ArrowLeftIcon aria-hidden className="size-3.5" />
                                {m(msg("Back"))}
                              </span>
                            ) : (
                              <XIcon aria-hidden className="size-3.5" />
                            )}
                          </button>
                        </div>
                      </header>
                    )}
                    {detailsPane === pane ? (
                      <div ref={setDetailsMount} className="shrink-0" />
                    ) : null}
                    {mainTerminalId ? null : stoppedNote}
                    {kind === "output" && tabPane?.itemId ? (
                      <div className="min-h-0 flex-1 overflow-auto p-2 font-mono text-xs">
                        <CommandOutputPanel
                          environmentId={tabPane.thread.environmentId}
                          threadId={tabPane.thread.threadId}
                          itemId={tabPane.itemId}
                          resizable="full"
                        />
                      </div>
                    ) : kind !== "panel" && !available.includes(kind) ? (
                      <p role="status" className="p-3 text-sm text-muted-foreground">
                        {m(msg("Pane unavailable"))}
                      </p>
                    ) : kind === "plan" && plan ? (
                      <div className="min-h-0 flex-1 overflow-auto p-3">
                        {plan.type === "proposed_plan" ? (
                          <ChatMarkdown text={plan.markdown} cwd={undefined} />
                        ) : (
                          <ul className="space-y-2 text-sm">
                            {plan.steps.map((step) => (
                              <li key={step.id} className="flex gap-2">
                                <input
                                  type="checkbox"
                                  checked={step.status === "completed"}
                                  disabled
                                  aria-label={step.text}
                                />
                                <span>{step.text}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    ) : (
                      <div ref={setMount} className="relative min-h-0 min-w-0 flex-1" />
                    )}
                  </section>
                </WorkspacePaneDock>
              ) : null
            }
          />
        </WorkspaceTabPanel>
      </TabsRightPanelProvider>
    </div>
  );
}

function WorkspacePaneDock({
  open,
  onClose,
  children,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  return (
    <div ref={setContainer} className="h-full min-h-0">
      {container ? (
        <RightPanelSheet
          open={open}
          onClose={onClose}
          instant={!open}
          dock={{ container, inline: !open }}
        >
          {children}
        </RightPanelSheet>
      ) : null}
    </div>
  );
}
