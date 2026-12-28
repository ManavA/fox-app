import { confirmNativeReturn, useAgentTerminal } from "../state/agentTerminal";
import { isElectron } from "../env";
import { cn } from "../lib/utils";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../terminalUiStateStore";
import { useComposerDraftStore, type DraftId } from "../composerDraftStore";
import { workspaceTabRoute } from "./workspaceTabRoute";
import { Button } from "../components/ui/button";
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
  nativeAgentMatchesProvider,
  readNativeTerminalId,
} from "@t3tools/contracts/terminal";
import { useThreadTerminalActions } from "../components/terminal/useThreadTerminalActions";
import {
  focusTerminal,
  focusTerminalOnNavigation,
  terminalViewportActions,
} from "../lib/terminalFocus";
import { confirmTerminalClose } from "../lib/terminalCloseConfirm";
import { useOwnerWindow } from "../lib/ownerWindow";
import { readTerminalRunState, useKnownTerminalSessions } from "../state/terminalSessions";
import { paneIds, removePane } from "../panes/paneTree";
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
  readFocusContext,
  registerCommands,
} from "../shortcuts/dispatcher";
import { resolveWorkspacePrefix } from "./workspacePrefix";
import { resolveWorkspaceShortcut } from "./workspaceShortcuts";
import { isCommandPaletteOpen } from "../commandPaletteBus";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useAtomValue } from "@effect/atom-react";
import { environmentServerConfigsAtom, primaryServerKeybindingsAtom } from "../state/server";
import {
  AuthOrchestrationOperateScope,
  AuthPreviewOperateScope,
  AuthTerminalOperateScope,
  AuthFilesystemReadScope,
} from "@t3tools/contracts/auth";
import { msg, useGT, useMessages } from "gt-react";
import { PlusIcon, XIcon } from "lucide-react";
import { PaneSplit } from "../panes/PaneSplit";
import { useEnvironmentScope } from "../state/session";
import { isPreviewAvailableFor } from "../browser/previewRuntime";
import {
  SplitMenu,
  WORKSPACE_SPLIT_PANES,
  workspacePaneShowsSurface,
  type SplitPaneKind,
} from "./SplitMenu";
import { scopedProjectKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigate } from "@tanstack/react-router";
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useStore } from "zustand";
import { TabsRightPanelProvider } from "../components/chat/ChatRightPanelContext";
import { RightPanelMaximizeControl } from "../components/chat/PanelLayoutControls";
import { readThreadShell } from "../state/entities";
import { useThreadPopoutStore } from "../threadPopoutStore";
import { restoreRequestedWorkspacePanel, workspaceLayoutStore } from "../workspaceLayoutStore";
import { selectActiveRightPanelSurface, useRightPanelStore } from "../rightPanelStore";
import {
  closeWorkspaceTab,
  findWorkspaceTab,
  moveWorkspaceTab,
  openWorkspaceTab,
  retargetWorkspaceDraft,
  reopenWorkspaceTab,
  setWorkspaceSecondPane,
  updateWorkspaceTab,
  workspaceTabFocus,
  type WorkspaceTab,
} from "./workspaceLayout";
import { WorkspaceChatPane, WorkspaceTabPanel, WorkspaceTabs } from "./WorkspaceTabs";

import { useWorkspaceTabLaunch } from "./useWorkspaceTabLaunch";
import { terminalEnvironment } from "../state/terminal";
import { useAtomCommand } from "../state/use-atom-command";

declare module "@tanstack/react-router" {
  interface HistoryState {
    workspacePrimary?: ScopedThreadRef;
    workspaceEmpty?: true;
  }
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
  const workspaceId = useId();
  const view = useOwnerWindow();
  const terminalActions = useThreadTerminalActions(thread);
  const { returnToFox } = useAgentTerminal();
  const [returningToFox, setReturningToFox] = useState(false);
  const tabLaunch = useWorkspaceTabLaunch(project);
  const adoptNative = useAtomCommand(terminalEnvironment.adoptNative, "adopt native session");
  const resumeTerminal = useAtomCommand(terminalEnvironment.open, "resume terminal");
  const m = useMessages();
  const pinned = useClientSettings((settings) => settings.pinnedWorkspacePane);
  const gt = useGT();
  const [titlebar, setTitlebar] = useState<HTMLDivElement | null>(null);
  const [mount, setMount] = useState<HTMLElement | null>(null);
  const paneRegion = useRef<HTMLElement>(null);
  const chatRegion = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  const splitButton = useRef<HTMLButtonElement>(null);
  const newTabButton = useRef<HTMLButtonElement>(null);
  const prefixArmedAt = useRef<number | null>(null);
  const terminalPrefixKey = useClientSettings((settings) => settings.terminalPrefixKey);
  const measure = useStableCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    const update = () => setCompact(node.clientWidth < 720 || window.innerWidth < 760);
    update();
    return observeResize(node, update);
  });

  const layout = useStore(workspaceLayoutStore, (state) => state.layout);
  const { environmentId, threadId } = thread;
  const { projectId } = project;
  const active = scopedThreadKey(thread);
  const key = scopedProjectKey(project);
  const space = layout.spaces.find((candidate) => scopedProjectKey(candidate.project) === key);
  const tab = space?.tabs.find((candidate) => candidate.id === active);
  const tabPane = tab?.panes.beside;
  const paneKey = tab ? workspaceTabFocus(tab).paneId : "chat";
  const singlePane = compact || tab?.zoomed === true;
  const showPaneFocus = !singlePane && tab !== undefined && typeof tab.root !== "string";
  const kind = tabPane?.kind === "chat" ? null : (tabPane?.kind ?? null);
  const selectedSurface = useRightPanelStore((state) =>
    selectActiveRightPanelSurface(state.byThreadKey, thread),
  );
  const isPaneOpen = (pane: SplitPaneKind) =>
    kind === pane || (kind === "panel" && workspacePaneShowsSurface(pane, selectedSurface));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves keyboard focus to the opened pane
  useLayoutEffect(() => {
    if (background || kind === null || paneKey !== "beside") return;
    const pane = paneRegion.current;
    if (pane && !pane.contains(view.document.activeElement)) {
      pane.focus({ preventScroll: true });
    }
  }, [background, kind, paneKey, view]);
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
        ?.providers.filter((provider) => nativeAgentMatchesProvider(nativeAgent.agent, provider))
        .length === 1,
  );
  const nativeAction = terminalSession?.state.summary?.nativeSessionHandoffPending
    ? null
    : (terminalSession?.state.summary?.nativeSessionAvailable === true ||
          nativeAgent?.agent === "claude") &&
        (terminalSession?.state.status === "exited" || terminalSession?.state.status === "error")
      ? "resume"
      : nativeAgent && terminalSession?.state.status === "error"
        ? "start"
        : null;
  const nativeActionInput =
    canOperateTerminal && terminalSession?.state.summary?.cwd && nativeAction
      ? ({
          threadId,
          terminalId: terminalSession.target.terminalId,
          cwd: terminalSession.state.summary.cwd,
          worktreePath: terminalSession.state.summary.worktreePath,
          nativeAgentAction: nativeAction,
        } as const)
      : null;
  const worktreePath =
    threadWorkspace?.worktreePath ?? terminalSession?.state.summary?.worktreePath ?? null;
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
    changeTab((value) =>
      value.focusedPane === paneId ? value : { ...value, focusedPane: paneId },
    );
  };
  const openSplit = (next: SplitPaneKind) =>
    changeTab((value) =>
      setWorkspaceSecondPane(value, {
        kind: next,
        thread,
        ...(next === "output" && commandId ? { itemId: commandId } : {}),
      }),
    );
  const zoom = useStableCallback(() => {
    if (!tabPane) useRightPanelStore.getState().show(thread, true);
    changeTab((value) =>
      value.panes.beside ? { ...value, focusedPane: "beside", zoomed: !value.zoomed } : value,
    );
    return true;
  });
  const closeExtraPane = (paneId: string) => {
    changeTab((value) => {
      const remaining = removePane(value.root, paneId);
      if (remaining === null) return value;
      const { [paneId]: _closed, ...panes } = value.panes;
      return {
        ...value,
        root: remaining,
        panes,
        zoomed: false,
        focusedPane: value.focusedPane === paneId ? "chat" : value.focusedPane,
      };
    });
  };
  const closeSplit = () => {
    if (!tabPane || kind === null) return;
    const restoreFocus = paneRegion.current?.contains(view.document.activeElement);
    changeTab((value) => setWorkspaceSecondPane(value, tabPane));
    if (kind !== "plan" && kind !== "output") useRightPanelStore.getState().close(thread);
    if (restoreFocus) queueMicrotask(() => chatRegion.current?.focus({ preventScroll: true }));
  };
  const canAdoptNative =
    nativeProviderAvailable &&
    canOperateOrchestration &&
    terminalSession?.state.summary?.nativeSessionAvailable === true &&
    terminalSession.state.status !== "error";
  const switchToFox = async () => {
    if (returningToFox) return;
    setReturningToFox(true);
    try {
      if (tabPane?.terminalId === AGENT_TERMINAL_ID) {
        if (await returnToFox(thread)) closeSplit();
      } else if (draftId !== undefined && tabPane?.terminalId && canAdoptNative) {
        if (!(await confirmNativeReturn(thread, tabPane.terminalId))) return;
        const adopted = await adoptNative({
          environmentId,
          input: { threadId, terminalId: tabPane.terminalId, projectId },
        });
        if (adopted._tag !== "Success") return;
        const next = { environmentId, threadId: adopted.value.threadId };
        workspaceLayoutStore
          .getState()
          .updateLayout((layout) => retargetWorkspaceDraft(layout, draftId, next, project));
        useComposerDraftStore.getState().clearDraftThread(thread);
        await navigate({ to: "/$environmentId/$threadId", params: next, replace: true });
      }
    } finally {
      setReturningToFox(false);
    }
  };
  const closePane = async () => {
    const terminalId = tabPane?.terminalId;
    if (kind !== "terminal" || !terminalId || terminalId === AGENT_TERMINAL_ID || !view) {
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
          return rest;
        }),
      {
        restore: () => {
          changeTab((value) =>
            value.panes.beside ? value : setWorkspaceSecondPane(value, tabPane),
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
    if (!tabPane) return false;
    void closePane();
    return true;
  });
  const togglePane = (pane: SplitPaneKind) => {
    if (isPaneOpen(pane)) void closePane();
    else openSplit(pane);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- handles Escape after widgets in the pane, including portal content
  useLayoutEffect(() => {
    if (background) return;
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
          if (!paneRegion.current?.contains(event.target) || isCommandPaletteOpen()) return false;
          if (!toggleCloseSplit()) return false;
          event.preventDefault();
        },
      },
    );
  }, [background, toggleCloseSplit, view]);
  const rememberTerminal = (terminalId: string) =>
    changeTab((value) => {
      const beside = value.panes.beside;
      return beside?.kind !== "terminal" || beside.terminalId === terminalId
        ? value
        : { ...value, terminalId, panes: { ...value.panes, beside: { ...beside, terminalId } } };
    });
  const showAgentTerminal = (terminalId: string) => {
    changeTab((value) =>
      value.panes.beside?.kind === "terminal"
        ? value
        : setWorkspaceSecondPane(value, { kind: "terminal", thread, terminalId }),
    );
    rememberTerminal(terminalId);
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

  const select = (nextTab: WorkspaceTab) => {
    if (nextTab.id === active) {
      focusPane(workspaceTabFocus(nextTab).paneId);
      return;
    }
    const pane = nextTab.panes[workspaceTabFocus(nextTab).paneId];
    if (nextTab.terminalTabId && pane?.kind === "terminal" && pane.terminalId) {
      focusTerminalOnNavigation(nextTab.thread, pane.terminalId);
    }
    navigateToTab(nextTab);
  };
  const close = (tab: WorkspaceTab) => {
    const store = workspaceLayoutStore.getState();
    store.updateLayout((current) => closeWorkspaceTab(current, project, tab.id));
    if (tab.id !== active) return;
    const nextSpace = workspaceLayoutStore
      .getState()
      .layout.spaces.find((candidate) => scopedProjectKey(candidate.project) === key);
    const nextTab = nextSpace?.tabs.find((candidate) => candidate.id === nextSpace.activeTab);
    if (nextTab) select(nextTab);
    else {
      const next = workspaceLayoutStore
        .getState()
        .layout.spaces.flatMap((space) => space.tabs.filter((tab) => tab.id === space.activeTab))
        .at(-1);
      if (next) select(next);
      else void navigate({ to: "/", state: { workspaceEmpty: true } });
    }
  };
  const reopen = () => {
    const store = workspaceLayoutStore.getState();
    const closed = store.layout.closedTab;
    if (!closed) return;
    store.updateLayout(reopenWorkspaceTab);
    select(closed.tab);
  };
  const handleTabShortcut = useStableCallback((event: KeyboardEvent) => {
    if (!space || !tab || isCommandPaletteOpen()) return false;
    const focus = readFocusContext(event);
    if (focus.terminalFocus && paneRegion.current?.contains(event.target as Node)) {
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
        switch (prefix.action) {
          case "new":
            newTabButton.current?.click();
            break;
          case "split": {
            const surface = selectActiveRightPanelSurface(
              useRightPanelStore.getState().byThreadKey,
              thread,
            );
            if (surface?.kind !== "terminal") break;
            const launched = terminalActions.launchTerminal({
              place: (terminalId) =>
                useRightPanelStore.getState().splitTerminal(thread, surface.id, terminalId),
              startIn: surface.activeTerminalId,
            });
            if (launched) {
              focusTerminal(thread, launched.terminalId);
              void launched.result;
            }
            break;
          }
          case "next": {
            const next = space.tabs[(space.tabs.indexOf(tab) + 1) % space.tabs.length];
            if (next !== undefined) select(next);
            break;
          }
          case "close":
            close(tab);
            break;
          case "copy":
            const surface = selectActiveRightPanelSurface(
              useRightPanelStore.getState().byThreadKey,
              thread,
            );
            const terminalId =
              surface?.kind === "terminal" ? surface.activeTerminalId : tabPane?.terminalId;
            if (terminalId) terminalViewportActions(thread, terminalId)?.copyMode();
            break;
        }
        return;
      }
    } else {
      prefixArmedAt.current = null;
    }
    const action = resolveWorkspaceShortcut(
      event,
      appAtomRegistry.get(primaryServerKeybindingsAtom),
      {
        ...focus,
        previewOpen: kind === "preview",
        rightPanelOpen: kind !== null,
        draftThreadRoute: draftId !== undefined,
        terminalOpen:
          kind === "terminal" ||
          selectThreadTerminalUiState(
            useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
            thread,
          ).terminalOpen,
      },
    );
    if (action === null || action.kind === "new") return false;
    const index = space.tabs.indexOf(tab);
    const next =
      action.kind === "jump"
        ? space.tabs[action.index]
        : action.kind === "cycle"
          ? space.tabs[(index + action.step + space.tabs.length) % space.tabs.length]
          : tab;
    if (!next) return false;
    if (blockConfirmationShortcut(event)) return;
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

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div
        className={cn(
          "workspace-titlebar relative z-10 flex min-h-(--workspace-topbar-height) shrink-0 items-end gap-1 bg-sidebar whitespace-nowrap",
          isElectron && "drag-region",
        )}
      >
        <WorkspaceTabs
          workspaceId={workspaceId}
          tabs={space?.tabs ?? []}
          active={active}
          canReopen={layout.closedTab !== null}
          onSelect={select}
          onClose={close}
          onReopen={reopen}
          onMove={(tab, by) =>
            workspaceLayoutStore
              .getState()
              .updateLayout((current) => moveWorkspaceTab(current, project, tab.id, by))
          }
        />
        <Menu>
          <MenuTrigger
            render={
              <Button ref={newTabButton} variant="ghost" size="icon-sm" aria-label={gt`New tab`} />
            }
            className="mb-0.5"
          >
            <PlusIcon aria-hidden />
          </MenuTrigger>
          <MenuPopup align="start">
            {tabLaunch.choices.map(({ kind, title }) => (
              <MenuItem key={kind} onClick={() => void tabLaunch.launch(kind)}>
                {title}
              </MenuItem>
            ))}
            {tabLaunch.hasWorktree ? (
              <MenuSub>
                <MenuSubTrigger>{gt`New worktree`}</MenuSubTrigger>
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
          </MenuPopup>
        </Menu>
        {pinned !== "none" &&
        available.includes(pinned) &&
        !(pinned === "changes" && changedFiles > 0) &&
        !(pinned === "plan" && plan) ? (
          <button
            type="button"
            aria-pressed={isPaneOpen(pinned)}
            onClick={() => togglePane(pinned)}
            className="max-w-28 truncate px-2 py-1 font-mono text-xs text-muted-foreground hover:text-foreground focus-visible:outline-ring"
          >
            {m(WORKSPACE_SPLIT_PANES[pinned].label)}
          </button>
        ) : null}
        {canReadFiles && changedFiles > 0 ? (
          <button
            type="button"
            aria-pressed={isPaneOpen("changes")}
            onClick={() => togglePane("changes")}
            className="max-w-28 truncate px-2 py-1 font-mono text-xs text-muted-foreground hover:text-foreground focus-visible:outline-ring"
          >
            {gt`Changes ${{ count: changedFiles }}`}
          </button>
        ) : null}
        {hasPreview && pinned !== "preview" ? (
          <button
            type="button"
            aria-pressed={isPaneOpen("preview")}
            onClick={() => togglePane("preview")}
            className="px-2 py-1 font-mono text-xs text-muted-foreground hover:text-foreground focus-visible:outline-ring"
          >
            {m(WORKSPACE_SPLIT_PANES.preview.label)}
          </button>
        ) : null}
        {plan ? (
          <button
            type="button"
            aria-pressed={isPaneOpen("plan")}
            onClick={() => togglePane("plan")}
            className="px-2 py-1 font-mono text-xs text-muted-foreground hover:text-foreground focus-visible:outline-ring"
          >
            {m(WORKSPACE_SPLIT_PANES.plan.label)}
          </button>
        ) : null}
        {singlePane && tab && paneIds(tab.root).length > 1 ? (
          <Menu>
            <MenuTrigger render={<Button type="button" variant="ghost" size="sm" />}>
              {m(msg("Switch pane"))}
            </MenuTrigger>
            <MenuPopup align="end">
              {paneIds(tab.root).map((id) => {
                const pane = tab.panes[id];
                if (!pane) return null;
                const label =
                  pane.kind === "chat"
                    ? (readThreadShell(pane.thread)?.title ?? m(msg("Chat")))
                    : m(WORKSPACE_SPLIT_PANES[pane.kind].label);
                return (
                  <MenuItem key={id} onClick={() => focusPane(id)}>
                    {label}
                  </MenuItem>
                );
              })}
            </MenuPopup>
          </Menu>
        ) : null}
        {available.length > 0 ? (
          <SplitMenu available={available} onSelect={togglePane} triggerRef={splitButton} />
        ) : null}
        {draftId !== undefined ? (
          <div
            ref={setTitlebar}
            className="shrink-0 pe-2 wco:pe-(--workspace-native-controls-inset)"
          />
        ) : null}
      </div>
      {space?.tabs
        .filter((other) => other.id !== active)
        .map((other) => (
          <WorkspaceTabPanel key={other.id} workspaceId={workspaceId} tabId={other.id} hidden />
        ))}
      <TabsRightPanelProvider
        titlebar={titlebar}
        workspace={{
          kind,
          mount,
          terminalId: tabPane?.terminalId,
          rememberTerminal,
          showAgentTerminal,
          focus: () => focusPane("beside"),
          showOutput: (target, itemId) =>
            changeTab((value) =>
              setWorkspaceSecondPane(value, { kind: "output", thread: target, itemId }),
            ),
        }}
      >
        <WorkspaceTabPanel
          key={active}
          workspaceId={workspaceId}
          tabId={active}
          ref={measure}
          className="min-h-0 min-w-0 flex-1 bg-background"
        >
          <PaneSplit
            layout={{ root: tab?.root ?? "chat", zoomed: singlePane }}
            minimumHorizontalPaneWidth={360}
            active={paneKey}
            onLayoutChange={({ root }) =>
              changeTab((value) => ({
                ...value,
                root,
                ...(kind && typeof root !== "string" && root.direction === "horizontal"
                  ? { paneRatios: { ...value.paneRatios, [kind]: root.ratio } }
                  : {}),
              }))
            }
            renderPane={(pane) =>
              pane === "chat" ? (
                <div
                  ref={chatRegion}
                  tabIndex={-1}
                  role="region"
                  aria-label={m(msg("Chat"))}
                  data-focused-workspace-pane={(showPaneFocus && paneKey === pane) || undefined}
                  className="workspace-pane flex h-full min-h-0 min-w-0 flex-col"
                  onPointerDownCapture={(event) => {
                    if (event.currentTarget.contains(event.target as Node)) focusPane("chat");
                  }}
                  onFocusCapture={(event) => {
                    if (event.currentTarget.contains(event.target)) focusPane("chat");
                  }}
                >
                  {children}
                </div>
              ) : tab?.panes[pane]?.kind === "chat" ? (
                <WorkspaceChatPane
                  thread={tab.panes[pane].thread}
                  focused={showPaneFocus && paneKey === pane}
                  onFocusPane={() => focusPane(pane)}
                  onClose={() => closeExtraPane(pane)}
                >
                  {renderChat(tab.panes[pane].thread, thread)}
                </WorkspaceChatPane>
              ) : kind !== null ? (
                <section
                  ref={paneRegion}
                  tabIndex={-1}
                  aria-label={m(WORKSPACE_SPLIT_PANES[kind].label)}
                  onPointerDownCapture={() => focusPane(pane)}
                  onFocusCapture={() => focusPane(pane)}
                  data-focused-workspace-pane={(showPaneFocus && paneKey === pane) || undefined}
                  className="workspace-pane flex h-full min-h-0 min-w-0 flex-col border-s border-border"
                >
                  <header className="flex min-h-8 shrink-0 items-center gap-2 border-b border-border bg-card px-3 text-xs font-medium">
                    {kind === "panel" ? null : m(WORKSPACE_SPLIT_PANES[kind].label)}
                    {kind === "terminal" && nativeActionInput ? (
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() =>
                          void resumeTerminal({ environmentId, input: nativeActionInput })
                        }
                      >
                        {nativeAction === "resume" ? gt`Resume` : gt`Retry`}
                      </Button>
                    ) : null}
                    {kind === "terminal" &&
                    canOperateTerminal &&
                    (tabPane?.terminalId === AGENT_TERMINAL_ID || canAdoptNative) ? (
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={returningToFox}
                        onClick={() => void switchToFox()}
                      >
                        {gt`Continue in Fox view`}
                      </Button>
                    ) : null}

                    <div className="ms-auto flex items-center gap-1">
                      {!compact ? (
                        <RightPanelMaximizeControl
                          maximized={tab?.zoomed === true}
                          onToggle={zoom}
                          shortcutLabel={null}
                        />
                      ) : null}
                      <button
                        type="button"
                        onClick={() => void closePane()}
                        aria-label={m(msg("Close pane"))}
                        className="grid size-7 place-items-center rounded-sm text-muted-foreground hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:size-11"
                      >
                        <XIcon aria-hidden className="size-3.5" />
                      </button>
                    </div>
                  </header>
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
              ) : null
            }
          />
        </WorkspaceTabPanel>
      </TabsRightPanelProvider>
    </div>
  );
}
