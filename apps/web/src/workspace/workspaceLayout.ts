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
  if (keepDraftId === undefined && next.closedTab?.tab.draftId === draftId) {
    next = {
      ...next,
      closedTab: {
        ...next.closedTab,
        project: project ?? { ...next.closedTab.project, environmentId: thread.environmentId },
        tab: replacement,
      },
    };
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
    };
  }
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
  if (!layout.spaces.some((space) => scopedProjectKey(space.project) === activeSpace)) {
    return {
      ...layout,
      activeSpace,
      closedTab: null,
      spaces: [...layout.spaces, { project, tabs: [tab], activeTab: tab.id }],
    };
  }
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
