import { DraftId, useComposerDraftStore } from "./composerDraftStore";
import { readThreadShell } from "./state/entities";
import { TurnItemId } from "@t3tools/contracts/baseSchemas";
import { scopedProjectKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Schema from "effect/Schema";
import { createStore } from "zustand";
import { resolveStorage, type StateStorage } from "./lib/storage";
import { selectActiveRightPanelSurface, useRightPanelStore } from "./rightPanelStore";
import { decodePaneTree, MAX_PANES_PER_TAB, paneIds } from "./panes/paneTree";
import {
  EMPTY_WORKSPACE_LAYOUT,
  openWorkspaceTab,
  retargetWorkspaceDraft,
  setWorkspaceSecondPane,
  type WorkspaceLayout,
  type WorkspacePane,
  type WorkspaceTab,
} from "./workspace/workspaceLayout";

export const WORKSPACE_LAYOUT_STORAGE_KEY = "t3code:workspace-layout";
const VERSION = 1;

interface WorkspaceSeedTab {
  readonly project: ScopedProjectRef;
  readonly thread: ScopedThreadRef;
  readonly secondPane?: WorkspacePane;
  readonly draftId?: DraftId;
}

const SavedPane = Schema.Struct({
  kind: Schema.Literals([
    "chat",
    "terminal",
    "changes",
    "files",
    "preview",
    "ready",
    "output",
    "plan",
  ]),
  thread: ScopedThreadRef,
  terminalId: Schema.optionalKey(Schema.String),
  itemId: Schema.optionalKey(TurnItemId),
});

const SavedTab = Schema.Struct({
  draftId: Schema.optionalKey(DraftId),
  thread: ScopedThreadRef,
  root: Schema.Unknown,
  panes: Schema.Record(Schema.String, SavedPane),
  focusedPane: Schema.String,
  zoomed: Schema.optionalKey(Schema.Boolean),
  terminalId: Schema.optionalKey(Schema.String),
  paneRatios: Schema.optionalKey(Schema.Record(Schema.String, Schema.Finite)),
});

const SavedLayout = Schema.Struct({
  version: Schema.Literal(VERSION),
  layout: Schema.Struct({
    activeSpace: Schema.NullOr(Schema.String),
    spaces: Schema.Array(
      Schema.Struct({
        project: ScopedProjectRef,
        activeTab: Schema.NullOr(Schema.String),
        tabs: Schema.Array(SavedTab),
      }),
    ),
    closedTab: Schema.NullOr(
      Schema.Struct({
        project: ScopedProjectRef,
        index: Schema.Int,
        tab: SavedTab,
      }),
    ),
  }),
});

const decodeSavedLayout = Schema.decodeUnknownSync(SavedLayout);

function restoreTab(tab: typeof SavedTab.Type): WorkspaceTab {
  const chat = { kind: "chat", thread: tab.thread } as const;
  const stored = decodePaneTree(tab.root);
  const ids = stored === null ? [] : paneIds(stored);
  const root =
    stored !== null &&
    ids.includes("chat") &&
    ids.length <= MAX_PANES_PER_TAB &&
    ids.every((id) => Object.hasOwn(tab.panes, id))
      ? stored
      : "chat";
  const restoredIds = paneIds(root);
  return {
    id: scopedThreadKey(tab.thread),
    ...(tab.draftId === undefined ? {} : { draftId: tab.draftId }),
    thread: tab.thread,
    root,
    panes: Object.fromEntries(restoredIds.map((id) => [id, id === "chat" ? chat : tab.panes[id]!])),
    focusedPane: restoredIds.includes(tab.focusedPane) ? tab.focusedPane : "chat",
    ...(tab.zoomed === undefined ? {} : { zoomed: tab.zoomed }),
    ...(tab.terminalId === undefined ? {} : { terminalId: tab.terminalId }),
    ...(tab.paneRatios === undefined
      ? {}
      : {
          paneRatios: Object.fromEntries(
            Object.entries(tab.paneRatios).map(([kind, ratio]) => [
              kind,
              Math.max(0.1, Math.min(0.9, ratio)),
            ]),
          ),
        }),
  };
}

function restoreLayout(raw: string | null): WorkspaceLayout | null {
  if (raw === null) return null;
  try {
    const { layout } = decodeSavedLayout(JSON.parse(raw));
    const spaces = layout.spaces.map((space) => {
      const tabs = space.tabs.map(restoreTab);
      const activeTab = tabs.find((tab) => tab.id === space.activeTab)?.id ?? tabs[0]?.id ?? null;
      return { ...space, tabs, activeTab };
    });
    return {
      spaces,
      activeSpace: spaces.some((space) => scopedProjectKey(space.project) === layout.activeSpace)
        ? layout.activeSpace
        : spaces[0]
          ? scopedProjectKey(spaces[0].project)
          : null,
      closedTab:
        layout.closedTab === null
          ? null
          : {
              ...layout.closedTab,
              index: Math.max(0, layout.closedTab.index),
              tab: restoreTab(layout.closedTab.tab),
            },
    };
  } catch {
    return null;
  }
}

export function readWorkspaceStartupTab(storage?: StateStorage): WorkspaceTab | null {
  const raw = resolveStorage(storage).getItem(WORKSPACE_LAYOUT_STORAGE_KEY);
  const layout = typeof raw === "string" ? restoreLayout(raw) : null;
  const space = layout?.spaces.find(
    (candidate) => scopedProjectKey(candidate.project) === layout.activeSpace,
  );
  return space?.tabs.find((candidate) => candidate.id === space.activeTab) ?? null;
}

function seedLayout(tabs: readonly WorkspaceSeedTab[]): WorkspaceLayout {
  return tabs.reduce<WorkspaceLayout>((layout, seed) => {
    const opened = openWorkspaceTab(layout, seed.project, seed.thread, seed.draftId);
    if (!seed.secondPane) return opened;
    const pane = seed.secondPane;
    const spaceKey = scopedProjectKey(seed.project);
    const tabId = scopedThreadKey(seed.thread);
    return {
      ...opened,
      spaces: opened.spaces.map((space) =>
        scopedProjectKey(space.project) === spaceKey
          ? {
              ...space,
              tabs: space.tabs.map((tab) =>
                tab.id === tabId ? setWorkspaceSecondPane(tab, pane) : tab,
              ),
            }
          : space,
      ),
    };
  }, EMPTY_WORKSPACE_LAYOUT);
}

interface WorkspaceLayoutState {
  readonly layout: WorkspaceLayout;
  readonly initialized: boolean;
  initialize: (tabs: readonly WorkspaceSeedTab[]) => void;
  restore: () => void;
  updateLayout: (update: (layout: WorkspaceLayout) => WorkspaceLayout) => void;
}

export function createWorkspaceLayoutStore(storage?: StateStorage) {
  const persistent = resolveStorage(storage);
  return createStore<WorkspaceLayoutState>()((set, get) => {
    let seen: string | null = null;
    const read = () => {
      const raw = persistent.getItem(WORKSPACE_LAYOUT_STORAGE_KEY);
      if (typeof raw !== "string" || raw === seen) return null;
      seen = raw;
      return restoreLayout(raw);
    };
    const save = (layout: WorkspaceLayout) => {
      seen = JSON.stringify({ version: VERSION, layout });
      persistent.setItem(WORKSPACE_LAYOUT_STORAGE_KEY, seen);
    };
    return {
      layout: EMPTY_WORKSPACE_LAYOUT,
      initialized: false,
      restore: () => {
        if (get().initialized) return;
        const layout = read();
        if (layout !== null) set({ layout, initialized: true });
      },
      initialize: (tabs) => {
        get().restore();
        if (get().initialized) return;
        const layout = seedLayout(tabs);
        set({ layout, initialized: true });
        save(layout);
      },
      updateLayout: (update) => {
        const current = get();
        if (!current.initialized) return;
        const latest = read() ?? current.layout;
        const layout = update(latest);
        if (layout !== current.layout) set({ layout });
        if (layout !== latest) save(layout);
      },
    };
  });
}

export function readClassicWorkspaceSeed(
  project: ScopedProjectRef,
  thread: ScopedThreadRef,
): WorkspaceSeedTab {
  const surface = selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, thread);
  const panel = surface?.kind;
  const kind =
    panel === "diff"
      ? "changes"
      : panel === "file" || panel === "files"
        ? "files"
        : panel === "preview" || panel === "terminal"
          ? panel
          : null;
  return kind === null
    ? { project, thread }
    : {
        project,
        thread,
        secondPane: {
          kind,
          thread,
          ...(surface?.kind === "terminal" ? { terminalId: surface.activeTerminalId } : {}),
        },
      };
}

export const workspaceLayoutStore = createWorkspaceLayoutStore({
  getItem: (key) => window.localStorage.getItem(key),
  setItem: (key, value) => window.localStorage.setItem(key, value),
  removeItem: (key) => window.localStorage.removeItem(key),
});

useComposerDraftStore.subscribe((state, previous) => {
  if (state.promotedDraftRedirects === previous.promotedDraftRedirects) return;
  const workspace = workspaceLayoutStore.getState();
  workspace.updateLayout((layout) => {
    for (const [draftId, thread] of Object.entries(state.promotedDraftRedirects)) {
      if (thread === previous.promotedDraftRedirects[draftId]) continue;
      const shell = readThreadShell(thread);
      const project = shell
        ? { environmentId: thread.environmentId, projectId: shell.projectId }
        : null;
      layout = retargetWorkspaceDraft(layout, DraftId.make(draftId), thread, project);
    }
    return layout;
  });
});
