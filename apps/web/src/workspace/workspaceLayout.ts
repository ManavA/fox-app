import type { TurnItemId } from "@t3tools/contracts/baseSchemas";
import { scopedProjectKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts/environment";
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
  | "output"
  | "plan";

export interface WorkspacePane {
  readonly kind: WorkspacePaneKind;
  readonly thread: ScopedThreadRef;
  readonly terminalId?: string;
  readonly itemId?: TurnItemId;
}

export interface WorkspaceTab {
  readonly id: string;
  readonly thread: ScopedThreadRef;
  readonly root: PaneNode;
  readonly panes: Readonly<Record<string, WorkspacePane>>;
  readonly focusedPane: string;
  readonly zoomed?: boolean;
  readonly terminalId?: string;
  readonly paneRatios?: Readonly<Partial<Record<WorkspacePaneKind, number>>>;
}

export interface WorkspaceSpace {
  readonly project: ScopedProjectRef;
  readonly tabs: readonly WorkspaceTab[];
  readonly activeTab: string | null;
}

export interface WorkspaceLayout {
  readonly spaces: readonly WorkspaceSpace[];
  readonly activeSpace: string | null;
  readonly closedTab: {
    readonly project: ScopedProjectRef;
    readonly index: number;
    readonly tab: WorkspaceTab;
  } | null;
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
): WorkspaceLayout {
  const spaceKey = scopedProjectKey(project);
  const tabId = scopedThreadKey(thread);
  const space = layout.spaces.find((candidate) => scopedProjectKey(candidate.project) === spaceKey);
  const existing = space?.tabs.find((candidate) => candidate.id === tabId);
  if (existing && space?.activeTab === tabId && layout.activeSpace === spaceKey) return layout;

  const tab =
    existing ??
    ({
      id: tabId,
      thread,
      root: CHAT_PANE,
      panes: { [CHAT_PANE]: { kind: "chat", thread } },
      focusedPane: CHAT_PANE,
    } satisfies WorkspaceTab);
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

export function setWorkspaceSecondPane(tab: WorkspaceTab, nextPane: WorkspacePane): WorkspaceTab {
  const pane =
    nextPane.kind === "terminal" && nextPane.terminalId === undefined && tab.terminalId
      ? { ...nextPane, terminalId: tab.terminalId }
      : nextPane;
  const beside = tab.panes[SECOND_PANE];
  const ratio = tab.paneRatios?.[pane.kind] ?? 0.5;
  const withRatio = (root: PaneNode) => (typeof root === "string" ? root : { ...root, ratio });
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
      root: withRatio(next.root),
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
      root: withRatio(tab.root),
      panes: { ...tab.panes, [SECOND_PANE]: pane },
      focusedPane: SECOND_PANE,
    };
  }
  const { [SECOND_PANE]: _, ...panes } = tab.panes;
  return {
    ...tab,
    root: removePane(tab.root, SECOND_PANE) ?? CHAT_PANE,
    panes,
    zoomed: false,
    focusedPane: tab.focusedPane === SECOND_PANE ? CHAT_PANE : tab.focusedPane,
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
  const projectKey = scopedProjectKey(project);
  const space = layout.spaces.find(
    (candidate) => scopedProjectKey(candidate.project) === projectKey,
  );
  const index = space?.tabs.findIndex((tab) => tab.id === tabId) ?? -1;
  const tab = space?.tabs[index];
  if (!space || !tab) return layout;

  const tabs = space.tabs.filter((candidate) => candidate.id !== tabId);
  return {
    ...layout,
    spaces: layout.spaces.map((candidate) =>
      candidate === space
        ? {
            ...space,
            tabs,
            activeTab:
              space.activeTab === tabId
                ? (tabs[index]?.id ?? tabs[index - 1]?.id ?? null)
                : space.activeTab,
          }
        : candidate,
    ),
    closedTab: { project, index, tab },
  };
}

export function reopenWorkspaceTab(layout: WorkspaceLayout): WorkspaceLayout {
  const closed = layout.closedTab;
  if (!closed) return layout;
  const { project, index, tab } = closed;
  const activeSpace = scopedProjectKey(project);
  return {
    activeSpace,
    closedTab: null,
    spaces: layout.spaces.map((space) => {
      if (scopedProjectKey(space.project) !== activeSpace) return space;
      const tabs = space.tabs.some((candidate) => candidate.id === tab.id)
        ? space.tabs
        : [...space.tabs.slice(0, index), tab, ...space.tabs.slice(index)];
      return { ...space, tabs, activeTab: tab.id };
    }),
  };
}

export function moveWorkspaceTab(
  layout: WorkspaceLayout,
  project: ScopedProjectRef,
  tabId: string,
  by: -1 | 1,
): WorkspaceLayout {
  const projectKey = scopedProjectKey(project);
  const space = layout.spaces.find(
    (candidate) => scopedProjectKey(candidate.project) === projectKey,
  );
  const index = space?.tabs.findIndex((tab) => tab.id === tabId) ?? -1;
  const tab = space?.tabs[index];
  const adjacent = space?.tabs[index + by];
  if (!space || !tab || !adjacent) return layout;
  const tabs = space.tabs.slice();
  tabs[index] = adjacent;
  tabs[index + by] = tab;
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
