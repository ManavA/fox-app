import { useThreadPreviewState } from "../previewStateStore";
import { useClientSettings } from "../hooks/useSettings";
import { AGENT_TERMINAL_ID } from "@t3tools/contracts/terminal";
import { useThreadTerminalActions } from "../components/terminal/useThreadTerminalActions";
import { confirmTerminalClose } from "../lib/terminalCloseConfirm";
import { useOwnerWindow } from "../lib/ownerWindow";
import { readTerminalRunState } from "../state/terminalSessions";
import { removePane } from "../panes/paneTree";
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
import { registerCommands } from "../shortcuts/dispatcher";
import {
  AuthPreviewOperateScope,
  AuthTerminalOperateScope,
  AuthFilesystemReadScope,
} from "@t3tools/contracts/auth";
import { msg, useGT, useMessages } from "gt-react";
import { XIcon } from "lucide-react";
import { PaneSplit } from "../panes/PaneSplit";
import { useEnvironmentScope } from "../state/session";
import { isPreviewAvailableFor } from "../browser/previewRuntime";
import { SplitMenu, WORKSPACE_SPLIT_PANES, type SplitPaneKind } from "./SplitMenu";
import { scopedProjectKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigate } from "@tanstack/react-router";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useStore } from "zustand";
import { TabsRightPanelProvider } from "../components/chat/ChatRightPanelContext";
import { readThreadShell } from "../state/entities";
import { useThreadPopoutStore } from "../threadPopoutStore";
import { buildThreadRouteParams } from "../threadRoutes";
import { readClassicWorkspaceSeed, workspaceLayoutStore } from "../workspaceLayoutStore";
import {
  closeWorkspaceTab,
  findWorkspaceTab,
  moveWorkspaceTab,
  openWorkspaceTab,
  reopenWorkspaceTab,
  setWorkspaceSecondPane,
  updateWorkspaceTab,
  type WorkspaceTab,
} from "./workspaceLayout";
import { WorkspaceTabs } from "./WorkspaceTabs";

declare module "@tanstack/react-router" {
  interface HistoryState {
    workspacePrimary?: ScopedThreadRef;
  }
}

export function WorkspaceView({
  thread,
  addressThread,
  background,
  project,
  children,
  renderChat,
}: {
  readonly thread: ScopedThreadRef;
  readonly addressThread: ScopedThreadRef;
  readonly background: boolean;
  readonly project: ScopedProjectRef;
  readonly children: ReactNode;
  readonly renderChat: (thread: ScopedThreadRef, host: ScopedThreadRef) => ReactNode;
}) {
  const navigate = useNavigate();
  const view = useOwnerWindow();
  const terminalActions = useThreadTerminalActions(thread);
  const m = useMessages();
  const pinned = useClientSettings((settings) => settings.pinnedWorkspacePane);
  const gt = useGT();
  const [mount, setMount] = useState<HTMLElement | null>(null);
  const [compact, setCompact] = useState(false);
  const splitButton = useRef<HTMLButtonElement>(null);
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
  const addressKey = scopedThreadKey(addressThread);
  const addressedChat =
    tab &&
    Object.entries(tab.panes).find(
      ([id, pane]) =>
        id !== "chat" && pane.kind === "chat" && scopedThreadKey(pane.thread) === addressKey,
    )?.[0];
  const paneKey =
    addressedChat ??
    (tab && tab.panes[tab.focusedPane]?.kind !== "chat" ? tab.focusedPane : "chat");
  const kind = tabPane?.kind === "chat" ? null : (tabPane?.kind ?? null);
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
  const canOperatePreview = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  const previewState = useThreadPreviewState(canOperatePreview ? thread : null);
  const previewAvailable = canOperatePreview && isPreviewAvailableFor(environmentId);
  const hasPreview =
    previewAvailable &&
    Object.values(previewState.sessions).some((session) => session.navStatus._tag !== "Idle");
  const canReadFiles = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const threadWorkspace = useThreadWorkspace(thread);
  const workspaceProject = useProject(project);
  const workspaceRevision = useWorkspaceMutationId(thread);
  const changedFiles = useChangesFileCount({
    thread,
    cwd: canReadFiles
      ? (threadWorkspace?.worktreePath ?? workspaceProject?.workspaceRoot)
      : undefined,
    project: workspaceProject,
    worktreePath: threadWorkspace?.worktreePath ?? null,
    workspaceRevision,
  });
  const available: SplitPaneKind[] = [
    ...(canOperateTerminal ? ["terminal" as const] : []),
    ...(canReadFiles ? ["changes" as const, "files" as const, "ready" as const] : []),
    ...(previewAvailable ? ["preview" as const] : []),
    ...(commandId ? ["output" as const] : []),
    ...(plan ? ["plan" as const] : []),
  ];
  const changeTab = (update: (tab: WorkspaceTab) => WorkspaceTab) =>
    workspaceLayoutStore
      .getState()
      .updateLayout((current) => updateWorkspaceTab(current, project, active, update));
  const openSplit = (next: SplitPaneKind) =>
    changeTab((value) =>
      setWorkspaceSecondPane(value, {
        kind: next,
        thread,
        ...(next === "output" && commandId ? { itemId: commandId } : {}),
      }),
    );
  const zoom = useStableCallback(() => {
    if (!tabPane) return false;
    changeTab((value) => ({ ...value, zoomed: !value.zoomed }));
    return true;
  });
  const closeExtraPane = (paneId: string) => {
    if (paneKey === paneId) focusChat("chat", thread);
    changeTab((value) => {
      const remaining = removePane(value.root, paneId);
      if (remaining === null) return value;
      const { [paneId]: _closed, ...panes } = value.panes;
      return { ...value, root: remaining, panes, focusedPane: "chat", zoomed: false };
    });
  };
  const closeSplit = () => {
    if (tabPane && kind !== null) changeTab((value) => setWorkspaceSecondPane(value, tabPane));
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
            { capture: true },
          ),
    [background, toggleCloseSplit, zoom],
  );
  const focusChat = (paneId: string, ref: ScopedThreadRef) => {
    changeTab((value) =>
      value.focusedPane === paneId ? value : { ...value, focusedPane: paneId },
    );
    if (scopedThreadKey(addressThread) === scopedThreadKey(ref)) return;
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(ref),
      state: { workspacePrimary: thread },
      replace: true,
    });
  };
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
              readClassicWorkspaceSeed(
                {
                  environmentId: threadRef.environmentId,
                  projectId: shell.projectId,
                },
                threadRef,
              ),
            ]
          : [];
      });
      initialize([...open, readClassicWorkspaceSeed(spaceRef, ref)]);
    }
    updateLayout((current) => openWorkspaceTab(current, spaceRef, ref));
  }, [environmentId, projectId, threadId]);

  const select = (nextTab: WorkspaceTab) => {
    if (nextTab.id === active) {
      focusChat("chat", thread);
      changeTab((value) =>
        value.focusedPane === "chat" ? value : { ...value, focusedPane: "chat" },
      );
      return;
    }
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(nextTab.thread),
    });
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
    else void navigate({ to: "/" });
  };
  const reopen = () => {
    const store = workspaceLayoutStore.getState();
    const closed = store.layout.closedTab;
    if (!closed) return;
    store.updateLayout(reopenWorkspaceTab);
    select(closed.tab);
  };
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="relative z-10 flex min-h-9 shrink-0 items-center border-b border-border bg-background">
        <WorkspaceTabs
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
        {pinned !== "none" &&
        available.includes(pinned) &&
        !(pinned === "changes" && changedFiles > 0) &&
        !(pinned === "plan" && plan) ? (
          <button
            type="button"
            onClick={() => openSplit(pinned)}
            className="max-w-28 truncate px-2 py-1 font-mono text-xs text-muted-foreground hover:text-foreground focus-visible:outline-ring"
          >
            {m(WORKSPACE_SPLIT_PANES[pinned].label)}
          </button>
        ) : null}
        {canReadFiles && changedFiles > 0 ? (
          <button
            type="button"
            onClick={() => openSplit("changes")}
            className="max-w-28 truncate px-2 py-1 font-mono text-xs text-muted-foreground hover:text-foreground focus-visible:outline-ring"
          >
            {gt`Changes ${{ count: changedFiles }}`}
          </button>
        ) : null}
        {hasPreview && pinned !== "preview" ? (
          <button
            type="button"
            onClick={() => openSplit("preview")}
            className="px-2 py-1 font-mono text-xs text-muted-foreground hover:text-foreground focus-visible:outline-ring"
          >
            {m(WORKSPACE_SPLIT_PANES.preview.label)}
          </button>
        ) : null}
        {plan ? (
          <button
            type="button"
            onClick={() => openSplit("plan")}
            className="px-2 py-1 font-mono text-xs text-muted-foreground hover:text-foreground focus-visible:outline-ring"
          >
            {m(WORKSPACE_SPLIT_PANES.plan.label)}
          </button>
        ) : null}
        {available.length > 0 ? (
          <SplitMenu available={available} onSelect={openSplit} triggerRef={splitButton} />
        ) : null}
      </div>
      <TabsRightPanelProvider
        workspace={{
          kind,
          mount,
          terminalId: tabPane?.terminalId,
          rememberTerminal,
          showAgentTerminal,
          showOutput: (target, itemId) =>
            changeTab((value) =>
              setWorkspaceSecondPane(value, { kind: "output", thread: target, itemId }),
            ),
        }}
      >
        <div key={active} ref={measure} role="tabpanel" className="min-h-0 min-w-0 flex-1">
          <PaneSplit
            layout={{ root: tab?.root ?? "chat", zoomed: compact || tab?.zoomed === true }}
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
                  role="region"
                  aria-label={m(msg("Chat"))}
                  className="flex h-full min-h-0 min-w-0 flex-col"
                  onPointerDownCapture={() => focusChat("chat", thread)}
                  onFocusCapture={() => focusChat("chat", thread)}
                >
                  {children}
                </div>
              ) : tab?.panes[pane]?.kind === "chat" ? (
                <section
                  aria-label={m(msg("Another chat"))}
                  data-side-chat-pane={tab.panes[pane].thread.threadId}
                  onPointerDownCapture={() => focusChat(pane, tab.panes[pane]!.thread)}
                  onFocusCapture={() => focusChat(pane, tab.panes[pane]!.thread)}
                  className="flex h-full min-w-0 flex-col overflow-hidden border-s border-border"
                >
                  <header className="flex min-h-8 shrink-0 items-center justify-between border-b border-border px-2 font-mono text-xs">
                    {readThreadShell(tab.panes[pane].thread)?.title ?? m(msg("Chat"))}
                    <button
                      type="button"
                      aria-label={m(msg("Close pane"))}
                      onClick={() => closeExtraPane(pane)}
                      className="p-1 text-muted-foreground hover:text-foreground focus-visible:outline-ring"
                    >
                      <XIcon aria-hidden className="size-3.5" />
                    </button>
                  </header>
                  <div className="flex min-h-0 flex-1 flex-col">
                    {renderChat(tab.panes[pane].thread, thread)}
                  </div>
                </section>
              ) : kind !== null ? (
                <section
                  aria-label={m(WORKSPACE_SPLIT_PANES[kind].label)}
                  className="flex h-full min-h-0 min-w-0 flex-col border-s border-border"
                >
                  <header className="flex min-h-8 shrink-0 items-center justify-between border-b border-border px-2 font-mono text-xs">
                    {m(WORKSPACE_SPLIT_PANES[kind].label)}
                    <button
                      type="button"
                      onClick={() => void closePane()}
                      aria-label={m(msg("Close pane"))}
                      className="p-1 text-muted-foreground hover:text-foreground focus-visible:outline-ring"
                    >
                      <XIcon aria-hidden className="size-3.5" />
                    </button>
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
                  ) : !available.includes(kind) ? (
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
        </div>
      </TabsRightPanelProvider>
    </div>
  );
}
