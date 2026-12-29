import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { DraftId } from "../composerDraftStore";
import type { TurnItemId } from "@t3tools/contracts/baseSchemas";
import { scopedProjectKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts/environment";
import type { RightPanelKind, RightPanelSurface } from "../rightPanelStore";
import {
  MAX_PANES_PER_TAB,
  paneIds,
  removePane,
  splitPane,
  type PaneNode,
  type SplitDirection,
} from "../panes/paneTree";

export type WorkspacePaneKind =
  | "chat"
  | "terminal"
  | "changes"
  | "files"
  | "preview"
  | "ready"
  | "panel"
  | "output"
  | "plan";

const SURFACE_PANES = {
  diff: "changes",
  files: "files",
  file: "files",
  preview: "preview",
  device: "panel",
  terminal: "terminal",
  "pull-request": "panel",
  "pull-requests": "panel",
  subagents: "panel",
  fox: "ready",
  issue: "panel",
  thread: "panel",
  "linked-thread": "panel",
  "workflow-run": "panel",
} as const satisfies Record<RightPanelKind | RightPanelSurface["kind"], WorkspacePaneKind>;

export function workspacePaneForSurface(kind: RightPanelSurface["kind"]): WorkspacePaneKind {
  return SURFACE_PANES[kind];
}

export function workspacePaneShowsSurface(
  pane: WorkspacePaneKind,
  surface: RightPanelSurface | null | undefined,
): boolean {
  return surface != null && (pane === "panel" || workspacePaneForSurface(surface.kind) === pane);
}

export interface WorkspacePane {
  readonly kind: WorkspacePaneKind;
  readonly thread: ScopedThreadRef;
  readonly terminalId?: string;
  readonly itemId?: TurnItemId;
}

export interface WorkspaceTab {
  readonly id: string;
  readonly draftId?: DraftId;
  readonly draftTitle?: string;
  readonly thread: ScopedThreadRef;
  readonly root: PaneNode;
  readonly panes: Readonly<Record<string, WorkspacePane>>;
  readonly focusedPane: string;
  readonly zoomed?: boolean;
  readonly terminalTabId?: string;
  readonly nativeLaunchFailed?: boolean;
  readonly nativeLaunchSelection?: ModelSelection;
  readonly terminalId?: string;
  readonly paneWidths?: Readonly<Partial<Record<WorkspacePaneKind, number>>>;
  readonly paneRatios?: Readonly<Partial<Record<WorkspacePaneKind, number>>>;
}

export interface WorkspaceSpace {
  readonly project: ScopedProjectRef;
  readonly tabs: readonly WorkspaceTab[];
  readonly activeTab: string | null;
}

interface ClosedWorkspaceTab {
  readonly project: ScopedProjectRef;
  readonly index: number;
  readonly tab: WorkspaceTab;
}

export interface WorkspaceLayout {
  readonly spaces: readonly WorkspaceSpace[];
  readonly activeSpace: string | null;
  readonly closedTab: ClosedWorkspaceTab | null;
  readonly closedTabs?: readonly ClosedWorkspaceTab[] | undefined;
}
export const EMPTY_WORKSPACE_LAYOUT: WorkspaceLayout = {
  spaces: [],
  activeSpace: null,
  closedTab: null,
};

const CHAT_PANE = "chat";
const SECOND_PANE = "beside";

export function workspaceTabFocus(tab: WorkspaceTab) {
  const pane = tab.panes[tab.focusedPane];
  return {
    paneId: pane ? tab.focusedPane : CHAT_PANE,
    address: pane?.kind === "chat" ? pane.thread : tab.thread,
  };
}

export function openWorkspaceTab(
  layout: WorkspaceLayout,
  project: ScopedProjectRef,
  thread: ScopedThreadRef,
  draftId?: DraftId,
): WorkspaceLayout {
  if (draftId !== undefined) {
    layout = retargetWorkspaceDraft(layout, draftId, thread, project, draftId);
  }
  const spaceKey = scopedProjectKey(project);
  const tabId = scopedThreadKey(thread);
  const space = layout.spaces.find((candidate) => scopedProjectKey(candidate.project) === spaceKey);
  const existing = space?.tabs.find((candidate) => candidate.id === tabId);
  if (existing && space?.activeTab === tabId && layout.activeSpace === spaceKey) return layout;

  const tab = existing ?? createChatTab(thread, draftId);
  const nextSpace = {
    project,
    tabs: existing && space ? space.tabs : [...(space?.tabs ?? []), tab],
    activeTab: tabId,
  };
  return {
    ...layout,
    activeSpace: spaceKey,
    spaces: space
      ? layout.spaces.map((candidate) => (candidate === space ? nextSpace : candidate))
      : [...layout.spaces, nextSpace],
  };
}

export function openWorkspaceTerminalTab(
  layout: WorkspaceLayout,
  project: ScopedProjectRef,
  thread: ScopedThreadRef,
  terminalId: string,
  draftId?: DraftId,
  nativeLaunchFailed = false,
  nativeLaunchSelection?: ModelSelection,
): WorkspaceLayout {
  const opened = openWorkspaceTab(layout, project, thread, draftId);
  return updateWorkspaceTab(opened, project, scopedThreadKey(thread), (tab) => ({
    ...setWorkspaceSecondPane(tab, { kind: "terminal", thread, terminalId }),
    focusedPane: SECOND_PANE,
    terminalTabId: terminalId,
    ...(nativeLaunchFailed ? { nativeLaunchFailed } : {}),
    ...(nativeLaunchSelection === undefined ? {} : { nativeLaunchSelection }),
    zoomed: true,
  }));
}

export function retargetWorkspaceDraft(
  layout: WorkspaceLayout,
  draftId: DraftId,
  thread: ScopedThreadRef,
  project: ScopedProjectRef | null,
  keepDraftId?: DraftId,
): WorkspaceLayout {
  const id = scopedThreadKey(thread);
  const replacement = createChatTab(thread, keepDraftId);
  let next = layout;
  const space = layout.spaces.find((space) => space.tabs.some((tab) => tab.draftId === draftId));
  const draft = space?.tabs.find((tab) => tab.draftId === draftId);
  if (space && draft) {
    const spaceKey = scopedProjectKey(space.project);
    const destination = project ?? { ...space.project, environmentId: thread.environmentId };
    const destinationKey = scopedProjectKey(destination);
    const existing = layout.spaces
      .find((entry) => scopedProjectKey(entry.project) === destinationKey)
      ?.tabs.find((tab) => tab !== draft && tab.id === id);
    if (destinationKey !== spaceKey) {
      const moved = closeWorkspaceTab(layout, space.project, draft.id);
      const opened = openWorkspaceTab(moved, destination, thread);
      const active = layout.activeSpace === spaceKey && space.activeTab === draft.id;
      next = {
        ...(existing === undefined
          ? updateWorkspaceTab(opened, destination, id, () => replacement)
          : opened),
        activeSpace: active ? destinationKey : layout.activeSpace,
        closedTab: layout.closedTab,
        closedTabs: layout.closedTabs,
      };
    } else if (keepDraftId === undefined || draft.id !== id) {
      const tabs = space.tabs.flatMap((tab) =>
        tab === draft ? (existing === undefined ? [replacement] : []) : [tab],
      );
      next = {
        ...layout,
        spaces: layout.spaces.map((entry) =>
          entry === space
            ? { ...space, tabs, activeTab: space.activeTab === draft.id ? id : space.activeTab }
            : entry,
        ),
      };
    }
  }
  if (keepDraftId === undefined) {
    const retargetClosed = (closed: ClosedWorkspaceTab) =>
      closed.tab.draftId === draftId
        ? {
            ...closed,
            project: project ?? { ...closed.project, environmentId: thread.environmentId },
            tab: replacement,
          }
        : closed;
    if (next.closedTab?.tab.draftId === draftId) {
      next = { ...next, closedTab: retargetClosed(next.closedTab) };
    }
    if (next.closedTabs?.some(({ tab }) => tab.draftId === draftId)) {
      next = { ...next, closedTabs: next.closedTabs.map(retargetClosed) };
    }
  }
  return next;
}

function createChatTab(thread: ScopedThreadRef, draftId?: DraftId): WorkspaceTab {
  return {
    id: scopedThreadKey(thread),
    ...(draftId === undefined ? {} : { draftId }),
    thread,
    root: CHAT_PANE,
    panes: { [CHAT_PANE]: { kind: "chat", thread } },
    focusedPane: CHAT_PANE,
  };
}

/** The terminal of a terminal tab while its second pane shows something else, such as the preview. */
export function workspaceMainTerminalId(tab: WorkspaceTab | undefined): string | undefined {
  const beside = tab?.panes[SECOND_PANE]?.kind;
  // The right panel lists the terminal among its own tabs.
  return beside === undefined || ["terminal", "chat", "panel"].includes(beside)
    ? undefined
    : tab?.terminalTabId;
}

function showTabTerminal(tab: WorkspaceTab, terminalId: string): WorkspaceTab {
  return {
    ...tab,
    panes: {
      ...tab.panes,
      [SECOND_PANE]: { kind: "terminal", thread: tab.thread, terminalId },
    },
    focusedPane: SECOND_PANE,
    zoomed: true,
  };
}

export function setWorkspaceSecondPane(tab: WorkspaceTab, nextPane: WorkspacePane): WorkspaceTab {
  const pane =
    nextPane.kind === "terminal" && nextPane.terminalId === undefined && tab.terminalId
      ? { ...nextPane, terminalId: tab.terminalId }
      : nextPane;
  const beside = tab.panes[SECOND_PANE];
  if (!beside) {
    if (paneIds(tab.root).length >= MAX_PANES_PER_TAB) return tab;
    const next = addWorkspacePalettePane(
      { ...tab, focusedPane: CHAT_PANE },
      SECOND_PANE,
      pane,
      "horizontal",
    );
    return {
      ...next,
      ...(pane.terminalId ? { terminalId: pane.terminalId } : {}),
    };
  }
  if (
    beside.kind !== pane.kind ||
    beside.itemId !== pane.itemId ||
    scopedThreadKey(beside.thread) !== scopedThreadKey(pane.thread)
  ) {
    return {
      ...tab,
      panes: { ...tab.panes, [SECOND_PANE]: pane },
      focusedPane: SECOND_PANE,
      // The tab's terminal moves to the main pane, so the new pane may not cover it.
      ...(tab.terminalTabId === undefined ? {} : { zoomed: pane.kind === "terminal" }),
    };
  }
  const mainTerminalId = workspaceMainTerminalId(tab);
  if (mainTerminalId !== undefined) return showTabTerminal(tab, mainTerminalId);
  const { [SECOND_PANE]: _, ...panes } = tab.panes;
  return {
    ...tab,
    root: removePane(tab.root, SECOND_PANE) ?? CHAT_PANE,
    panes,
    zoomed: false,
    focusedPane: CHAT_PANE,
  };
}

export function addWorkspacePalettePane(
  tab: WorkspaceTab,
  id: string,
  pane: WorkspacePane,
  direction: SplitDirection,
): WorkspaceTab {
  const ids = paneIds(tab.root);
  if (ids.length >= MAX_PANES_PER_TAB || ids.includes(id)) return tab;
  return {
    ...tab,
    root: splitPane(tab.root, tab.focusedPane, id, direction),
    panes: { ...tab.panes, [id]: pane },
    focusedPane: id,
  };
}

export function closeWorkspaceTab(
  layout: WorkspaceLayout,
  project: ScopedProjectRef,
  tabId: string,
): WorkspaceLayout {
  return closeWorkspaceTabs(layout, project, [tabId]);
}

export function closeWorkspaceTabs(
  layout: WorkspaceLayout,
  project: ScopedProjectRef,
  tabIds: readonly string[],
): WorkspaceLayout {
  const projectKey = scopedProjectKey(project);
  const space = layout.spaces.find(
    (candidate) => scopedProjectKey(candidate.project) === projectKey,
  );
  if (!space) return layout;
  const ids = new Set(tabIds);
  const closed = space.tabs.flatMap((tab, index) =>
    ids.has(tab.id) ? [{ project, index, tab }] : [],
  );
  const last = closed.find(({ tab }) => tab.id === space.activeTab) ?? closed.at(-1);
  if (!last) return layout;
  const tabs = space.tabs.filter((tab) => !ids.has(tab.id));
  const selected =
    space.activeTab !== null && ids.has(space.activeTab)
      ? ((space.tabs.slice(last.index + 1).find((tab) => !ids.has(tab.id)) ?? tabs.at(-1))?.id ??
        null)
      : space.activeTab;
  return {
    ...layout,
    spaces: layout.spaces.map((candidate) =>
      candidate === space ? { ...space, tabs, activeTab: selected } : candidate,
    ),
    closedTab: last,
    ...(closed.length > 1
      ? { closedTabs: closed.filter((entry) => entry !== last) }
      : layout.closedTabs === undefined
        ? {}
        : { closedTabs: undefined }),
  };
}

export function reopenWorkspaceTab(layout: WorkspaceLayout): WorkspaceLayout {
  const closed = layout.closedTab;
  if (!closed) return layout;
  const activeSpace = scopedProjectKey(closed.project);
  const spaces = new Map(layout.spaces.map((space) => [scopedProjectKey(space.project), space]));
  for (const { index, tab, project } of [closed, ...(layout.closedTabs ?? [])].sort(
    (a, b) => a.index - b.index,
  )) {
    const key = scopedProjectKey(project);
    const existing = spaces.get(key);
    const tabs = [...(existing?.tabs ?? [])];
    if (!tabs.some((candidate) => candidate.id === tab.id)) tabs.splice(index, 0, tab);
    spaces.set(key, {
      project,
      tabs,
      activeTab: key === activeSpace ? closed.tab.id : (existing?.activeTab ?? tab.id),
    });
  }
  return { activeSpace, spaces: [...spaces.values()], closedTab: null };
}

export function moveWorkspaceTab(
  layout: WorkspaceLayout,
  project: ScopedProjectRef,
  tabId: string,
  by: number,
): WorkspaceLayout {
  const projectKey = scopedProjectKey(project);
  const space = layout.spaces.find(
    (candidate) => scopedProjectKey(candidate.project) === projectKey,
  );
  const index = space?.tabs.findIndex((tab) => tab.id === tabId) ?? -1;
  const tab = space?.tabs[index];
  if (!space || !tab || !space.tabs[index + by]) return layout;
  const tabs = space.tabs.toSpliced(index, 1).toSpliced(index + by, 0, tab);
  return {
    ...layout,
    spaces: layout.spaces.map((candidate) =>
      candidate === space ? { ...space, tabs } : candidate,
    ),
  };
}

export function updateWorkspaceTab(
  layout: WorkspaceLayout,
  project: ScopedProjectRef,
  tabId: string,
  update: (tab: WorkspaceTab) => WorkspaceTab,
): WorkspaceLayout {
  const spaceKey = scopedProjectKey(project);
  const space = layout.spaces.find((candidate) => scopedProjectKey(candidate.project) === spaceKey);
  const tab = space?.tabs.find((candidate) => candidate.id === tabId);
  if (!space || !tab) return layout;
  const updated = update(tab);
  return updated === tab
    ? layout
    : {
        ...layout,
        spaces: layout.spaces.map((candidate) =>
          candidate === space
            ? { ...space, tabs: space.tabs.map((entry) => (entry === tab ? updated : entry)) }
            : candidate,
        ),
      };
}

export function findWorkspaceTab(
  layout: WorkspaceLayout,
  project: ScopedProjectRef,
  tabId: string,
): WorkspaceTab | undefined {
  const projectKey = scopedProjectKey(project);
  return layout.spaces
    .find((space) => scopedProjectKey(space.project) === projectKey)
    ?.tabs.find((tab) => tab.id === tabId);
}
