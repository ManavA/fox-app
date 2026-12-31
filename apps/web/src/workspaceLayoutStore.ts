import { ModelSelection } from "@t3tools/contracts/modelSelection";
import { DraftId, useComposerDraftStore } from "./composerDraftStore";
import { readThreadShell } from "./state/entities";
import { TurnItemId } from "@t3tools/contracts/baseSchemas";
import {
  parseScopedThreadKey,
  scopedProjectKey,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Schema from "effect/Schema";
import { createStore } from "zustand";
import { resolveStorage, type StateStorage } from "./lib/storage";
import { rightPanelHostRef, useRightPanelStore } from "./rightPanelStore";
import { getClientSettings } from "./hooks/useSettings";
import { getMessages, msg } from "gt-react";
import { toastManager } from "./components/ui/toast";
import { isThreadPoppedOut } from "./threadPopoutStore";
import { decodePaneTree, MAX_PANES_PER_TAB, paneIds } from "./panes/paneTree";
import {
  EMPTY_WORKSPACE_LAYOUT,
  openWorkspaceTab,
  reopenWorkspaceTab,
  retargetWorkspaceDraft,
  setWorkspaceSecondPane,
  updateWorkspaceTab,
  workspacePaneShowsSurface,
  type WorkspaceLayout,
  type WorkspacePane,
  type WorkspaceTab,
} from "./workspace/workspaceLayout";

export const WORKSPACE_LAYOUT_STORAGE_KEY = "t3code:workspace-layout";
const VERSION = 1;
const browserStorage: StateStorage = {
  getItem: (key) => window.localStorage.getItem(key),
  setItem: (key, value) => window.localStorage.setItem(key, value),
  removeItem: (key) => window.localStorage.removeItem(key),
};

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
    "panel",
    "output",
    "plan",
  ]),
  thread: ScopedThreadRef,
  terminalId: Schema.optionalKey(Schema.String),
  itemId: Schema.optionalKey(TurnItemId),
});

const SavedTab = Schema.Struct({
  draftId: Schema.optionalKey(DraftId),
  draftTitle: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(128))),
  thread: ScopedThreadRef,
  root: Schema.Unknown,
  panes: Schema.Record(Schema.String, SavedPane),
  focusedPane: Schema.String,
  zoomed: Schema.optionalKey(Schema.Boolean),
  terminalTabId: Schema.optionalKey(Schema.String),
  nativeLaunchFailed: Schema.optionalKey(Schema.Boolean),
  nativeLaunchSelection: Schema.optionalKey(ModelSelection),
  terminalId: Schema.optionalKey(Schema.String),
  paneWidths: Schema.optionalKey(Schema.Record(Schema.String, Schema.Finite)),
  paneRatios: Schema.optionalKey(Schema.Record(Schema.String, Schema.Finite)),
});

const SavedClosedTab = Schema.Struct({
  project: ScopedProjectRef,
  index: Schema.Int,
  tab: SavedTab,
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
    closedTab: Schema.NullOr(SavedClosedTab),
    closedTabs: Schema.optionalKey(Schema.Array(SavedClosedTab)),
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
  const beside = tab.panes.beside;
  const paneRatios =
    tab.paneRatios ??
    (beside &&
    typeof root !== "string" &&
    root.first === "chat" &&
    root.second === "beside" &&
    root.direction === "horizontal" &&
    root.ratio !== 0.5
      ? { [beside.kind]: root.ratio }
      : undefined);
  return {
    id: scopedThreadKey(tab.thread),
    ...(tab.draftId === undefined ? {} : { draftId: tab.draftId }),
    ...(tab.draftTitle === undefined ? {} : { draftTitle: tab.draftTitle }),
    thread: tab.thread,
    root,
    panes: Object.fromEntries(restoredIds.map((id) => [id, id === "chat" ? chat : tab.panes[id]!])),
    focusedPane: restoredIds.includes(tab.focusedPane) ? tab.focusedPane : "chat",
    ...(tab.zoomed === undefined ? {} : { zoomed: tab.zoomed }),
    ...(tab.terminalTabId === undefined ? {} : { terminalTabId: tab.terminalTabId }),
    ...(tab.nativeLaunchFailed === true ? { nativeLaunchFailed: true } : {}),
    ...(tab.nativeLaunchSelection === undefined
      ? {}
      : { nativeLaunchSelection: tab.nativeLaunchSelection }),
    ...(tab.terminalId === undefined ? {} : { terminalId: tab.terminalId }),
    ...(tab.paneWidths === undefined ? {} : { paneWidths: tab.paneWidths }),
    ...(paneRatios === undefined
      ? {}
      : {
          paneRatios: Object.fromEntries(
            Object.entries(paneRatios).map(([kind, ratio]) => [
              kind,
              Math.max(0.1, Math.min(0.9, ratio)),
            ]),
          ),
        }),
  };
}

function decodeLayout(raw: string | null) {
  if (raw === null) return null;
  try {
    return decodeSavedLayout(JSON.parse(raw)).layout;
  } catch {
    return null;
  }
}

function restoreLayout(raw: string | null): WorkspaceLayout | null {
  const layout = decodeLayout(raw);
  if (layout === null) return null;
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
    ...(layout.closedTabs === undefined
      ? {}
      : {
          closedTabs: layout.closedTabs.map((entry) => ({
            ...entry,
            index: Math.max(0, entry.index),
            tab: restoreTab(entry.tab),
          })),
        }),
    closedTab:
      layout.closedTab === null
        ? null
        : {
            ...layout.closedTab,
            index: Math.max(0, layout.closedTab.index),
            tab: restoreTab(layout.closedTab.tab),
          },
  };
}

export function readWorkspaceStartupTab(storage = browserStorage): WorkspaceTab | null {
  const raw = resolveStorage(storage).getItem(WORKSPACE_LAYOUT_STORAGE_KEY);
  const layout = typeof raw === "string" ? decodeLayout(raw) : null;
  const space = layout?.spaces.find(
    (candidate) => scopedProjectKey(candidate.project) === layout.activeSpace,
  );
  const tab = space?.tabs.find(
    (candidate) => scopedThreadKey(candidate.thread) === space.activeTab,
  );
  return tab === undefined ? null : restoreTab(tab);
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
  readonly storageRevision: number;
  readonly paneRequest?: { readonly tabId: string; readonly paneId: string; readonly zoom?: true };
  initialize: (tabs: readonly WorkspaceSeedTab[]) => void;
  restore: () => void;
  refreshFromStorage: () => void;
  updateLayout: (update: (layout: WorkspaceLayout) => WorkspaceLayout) => void;
}

export function createWorkspaceLayoutStore(storage?: StateStorage, flush?: () => void) {
  const persistent = resolveStorage(storage);
  return createStore<WorkspaceLayoutState>()((set, get) => {
    let seen: string | null = null;
    const read = () => {
      const raw = persistent.getItem(WORKSPACE_LAYOUT_STORAGE_KEY);
      if (typeof raw !== "string" || (get().initialized && raw === seen)) return null;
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
      storageRevision: 0,
      restore: () => {
        if (get().initialized) return;
        const layout = read();
        if (layout !== null) set({ layout, initialized: true });
      },
      refreshFromStorage: () => {
        if (!get().initialized) return;
        const layout = read();
        if (layout !== null) set({ layout, storageRevision: get().storageRevision + 1 });
      },
      initialize: (tabs) => {
        get().restore();
        if (get().initialized) return;
        const layout = seedLayout(tabs);
        set({ layout, initialized: true });
        save(layout);
        flush?.();
      },
      updateLayout: (update) => {
        const current = get();
        if (!current.initialized) return;
        const external = read();
        const latest = external ?? current.layout;
        const layout = update(latest);
        if (layout !== latest) save(layout);
        if (external !== null) set({ layout, storageRevision: current.storageRevision + 1 });
        else if (layout !== current.layout) set({ layout });
        if (layout === latest) return;
        const activeTab = (value: WorkspaceLayout) =>
          value.spaces.find((space) => scopedProjectKey(space.project) === value.activeSpace)
            ?.activeTab;
        if (
          layout.activeSpace !== latest.activeSpace ||
          activeTab(layout) !== activeTab(latest) ||
          layout.closedTab !== latest.closedTab
        ) {
          flush?.();
        }
      },
    };
  });
}

export const workspaceLayoutStore = createWorkspaceLayoutStore(browserStorage, () => {
  if (typeof window !== "undefined") {
    void window.desktopBridge?.flushLocalStorage?.().catch(() => undefined);
  }
});

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key === WORKSPACE_LAYOUT_STORAGE_KEY && event.storageArea === window.localStorage) {
      workspaceLayoutStore.getState().refreshFromStorage();
    }
  });
}

export function reopenLastWorkspaceTab(): WorkspaceTab | null {
  let tab: WorkspaceTab | null = null;
  workspaceLayoutStore.getState().updateLayout((current) => {
    tab = current.closedTab?.tab ?? null;
    return reopenWorkspaceTab(current);
  });
  return tab;
}

function workspacePanelsEnabled(): boolean {
  return typeof window !== "undefined" && getClientSettings().windowLayout === "tabs";
}

export function hasWorkspacePanel(thread: ScopedThreadRef): boolean {
  if (!workspacePanelsEnabled()) return false;
  const host = rightPanelHostRef(thread);
  if (isThreadPoppedOut(host)) return false;
  const key = scopedThreadKey(host);
  return workspaceLayoutStore
    .getState()
    .layout.spaces.some((space) =>
      space.tabs.some((tab) => tab.id === key && tab.draftId === undefined),
    );
}

const pendingPanelOpens = new Set<string>();

export function restoreRequestedWorkspacePanel(tab: WorkspaceTab): WorkspaceTab {
  if (!pendingPanelOpens.delete(tab.id) || tab.panes.beside || tab.draftId !== undefined)
    return tab;
  if (!useRightPanelStore.getState().byThreadKey[tab.id]?.isOpen) return tab;
  return setWorkspaceSecondPane(tab, { kind: "panel", thread: tab.thread });
}

useRightPanelStore.subscribe((next, previous) => {
  if (next.byThreadKey === previous.byThreadKey || !workspacePanelsEnabled()) return;
  if (next.userActionRevisionByThreadKey !== previous.userActionRevisionByThreadKey) {
    for (const [key, revision] of Object.entries(next.userActionRevisionByThreadKey)) {
      if (revision === previous.userActionRevisionByThreadKey[key]) continue;
      const state = next.byThreadKey[key];
      if (!state?.isOpen) pendingPanelOpens.delete(key);
      else if (
        state !== previous.byThreadKey[key] &&
        next.closeRevisionByThreadKey[key] === previous.closeRevisionByThreadKey[key]
      ) {
        const ref = parseScopedThreadKey(key);
        if (ref && !isThreadPoppedOut(ref) && readThreadShell(ref)) pendingPanelOpens.add(key);
      }
    }
  }
  let blocked = false;
  workspaceLayoutStore.getState().updateLayout((layout) => {
    for (const space of layout.spaces) {
      for (const tab of space.tabs) {
        if (tab.draftId !== undefined || isThreadPoppedOut(tab.thread)) continue;
        const key = tab.id;
        pendingPanelOpens.delete(key);
        const state = next.byThreadKey[key];
        const before = previous.byThreadKey[key];
        if (state === before) continue;
        const beside = tab.panes.beside;
        if (!state?.isOpen) {
          if (before?.isOpen && beside && beside.kind !== "output" && beside.kind !== "plan") {
            layout = updateWorkspaceTab(layout, space.project, key, (current) =>
              setWorkspaceSecondPane(current, beside),
            );
          }
          continue;
        }
        if (next.userActionRevisionByThreadKey[key] === previous.userActionRevisionByThreadKey[key])
          continue;
        const surface = state.surfaces.find((entry) => entry.id === state.activeSurfaceId);
        const closingSurface =
          next.closeRevisionByThreadKey[key] !== previous.closeRevisionByThreadKey[key];
        if (closingSurface && !beside) continue;
        layout = updateWorkspaceTab(layout, space.project, key, (current) => {
          if (
            beside?.kind === "panel" ||
            (beside && workspacePaneShowsSurface(beside.kind, surface))
          ) {
            return closingSurface || current.focusedPane === "beside"
              ? current
              : { ...current, focusedPane: "beside" };
          }
          // Changes alone need no row of tabs above them.
          const alone = surface?.kind === "diff" && state.surfaces.length === 1;
          const opened = setWorkspaceSecondPane(current, {
            kind: alone ? "changes" : "panel",
            thread: current.thread,
          });
          if (opened === current) blocked = true;
          return opened;
        });
      }
    }
    return layout;
  });
  if (blocked) {
    void getMessages().then((m) =>
      toastManager.add({
        type: "error",
        title: m(msg("Close a pane to make room for the panel.")),
      }),
    );
  }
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
