import { workspaceDisplayTree } from "./workspace/workspacePaneSizing";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";
import { createMemoryStorage } from "./lib/storage";
import { layoutPanes, paneIds } from "./panes/paneTree";
import {
  addWorkspacePalettePane,
  closeWorkspaceTab,
  openWorkspaceTab,
  reopenWorkspaceTab,
  setWorkspaceSecondPane,
  updateWorkspaceTab,
} from "./workspace/workspaceLayout";
import {
  createWorkspaceLayoutStore,
  readWorkspaceStartupTab,
  WORKSPACE_LAYOUT_STORAGE_KEY,
} from "./workspaceLayoutStore";

const environmentId = EnvironmentId.make("local");
const project = { environmentId, projectId: ProjectId.make("project") };
const first = { environmentId, threadId: ThreadId.make("first") };
const second = { environmentId, threadId: ThreadId.make("second") };

describe("workspace layout storage", () => {
  it("opens existing threads once, restores the selected pane and leaves classic data alone", () => {
    const storage = createMemoryStorage();
    const classicKey = "t3code:right-panel-state:v2";
    storage.setItem(classicKey, '{"classic":true}');
    const store = createWorkspaceLayoutStore(storage);
    expect(storage.getItem(WORKSPACE_LAYOUT_STORAGE_KEY)).toBeNull();
    store.getState().initialize([
      { project, thread: first },
      { project, thread: second, secondPane: { kind: "panel", thread: second } },
    ]);
    const read = store.getState().layout;
    expect(read.spaces[0]!.tabs.map((tab) => paneIds(tab.root))).toEqual([
      ["chat"],
      ["chat", "beside"],
    ]);
    const reopened = createWorkspaceLayoutStore(storage);
    reopened.getState().initialize([{ project, thread: first }]);
    expect(reopened.getState().layout).toEqual(read);
    expect(storage.getItem(classicKey)).toBe('{"classic":true}');
  });

  it("flushes the selected tab before restart", () => {
    const storage = createMemoryStorage();
    const disk = createMemoryStorage();
    const store = createWorkspaceLayoutStore(storage, () => {
      const raw = storage.getItem(WORKSPACE_LAYOUT_STORAGE_KEY);
      if (typeof raw === "string") disk.setItem(WORKSPACE_LAYOUT_STORAGE_KEY, raw);
    });
    store.getState().initialize([
      { project, thread: first },
      { project, thread: second },
    ]);
    store.getState().updateLayout((layout) => openWorkspaceTab(layout, project, first));
    expect(readWorkspaceStartupTab(disk)?.thread).toEqual(first);
  });

  it("recovers the selected host and split when a side chat had the address", () => {
    const storage = createMemoryStorage();
    const store = createWorkspaceLayoutStore(storage);
    store.getState().initialize([{ project, thread: first }]);
    store
      .getState()
      .updateLayout((layout) =>
        updateWorkspaceTab(layout, project, layout.spaces[0]!.activeTab!, (tab) =>
          addWorkspacePalettePane(tab, "side", { kind: "chat", thread: second }, "horizontal"),
        ),
      );

    const restored = readWorkspaceStartupTab(storage);
    expect(restored?.thread).toEqual(first);
    expect(restored?.focusedPane).toBe("side");
    expect(restored?.panes.side?.thread).toEqual(second);
    expect(paneIds(restored!.root)).toEqual(["chat", "side"]);
  });

  it("can open a chat when saved layout data is damaged", () => {
    const storage = createMemoryStorage();
    storage.setItem(WORKSPACE_LAYOUT_STORAGE_KEY, '{"version":1,"layout":{"spaces":[42]}}');
    const store = createWorkspaceLayoutStore(storage);
    store.getState().initialize([{ project, thread: first }]);
    expect(paneIds(store.getState().layout.spaces[0]!.tabs[0]!.root)).toEqual(["chat"]);
  });

  it("keeps a deliberately empty layout and its undo after reload", () => {
    const storage = createMemoryStorage();
    const store = createWorkspaceLayoutStore(storage);
    const seed = [{ project, thread: first }];
    store.getState().initialize(seed);
    const tab = store.getState().layout.spaces[0]!.tabs[0]!;
    store.getState().updateLayout((layout) => closeWorkspaceTab(layout, project, tab.id));
    const reopened = createWorkspaceLayoutStore(storage);
    reopened.getState().initialize(seed);
    expect(reopened.getState().layout.spaces[0]!.tabs).toEqual([]);
    reopened.getState().updateLayout(reopenWorkspaceTab);
    expect(reopened.getState().layout.spaces[0]!.tabs).toEqual([tab]);
  });
});

it("restores a saved pane width without applying it to other kinds", () => {
  const storage = createMemoryStorage();
  const store = createWorkspaceLayoutStore(storage);
  store
    .getState()
    .initialize([{ project, thread: first, secondPane: { kind: "terminal", thread: first } }]);
  const tab = store.getState().layout.spaces[0]!.tabs[0]!;
  store.getState().updateLayout((layout) =>
    updateWorkspaceTab(layout, project, tab.id, (current) => ({
      ...current,
      root: { direction: "horizontal", first: "chat", second: "beside", ratio: 0.55 },
    })),
  );
  const restored = readWorkspaceStartupTab(storage)!;
  const width = (tab: typeof restored, available: number) =>
    layoutPanes(workspaceDisplayTree(tab, available)).panes.get("beside")!.width * available;
  expect(width(restored, 1200)).toBeCloseTo(540);
  expect(width(restored, 1800)).toBeCloseTo(540);
  const files = setWorkspaceSecondPane(restored, { kind: "files", thread: first });
  expect(width(files, 1200)).toBeCloseTo(360);
  const resized = { ...files, paneWidths: { files: 460 } };
  store
    .getState()
    .updateLayout((layout) => updateWorkspaceTab(layout, project, tab.id, () => resized));
  const reopened = readWorkspaceStartupTab(storage)!;
  expect(width(reopened, 1200)).toBeCloseTo(460);
  expect(width(reopened, 1800)).toBeCloseTo(460);
});

it("publishes a remote close read by a local update before the storage event", () => {
  const storage = createMemoryStorage();
  const store = createWorkspaceLayoutStore(storage);
  store.getState().initialize([
    { project, thread: first },
    { project, thread: second },
  ]);
  const other = createWorkspaceLayoutStore(storage);
  other.getState().restore();
  const tab = other.getState().layout.spaces[0]!.tabs[0]!;
  other.getState().updateLayout((layout) => closeWorkspaceTab(layout, project, tab.id));

  store.getState().updateLayout((layout) => layout);
  expect(store.getState().layout.spaces[0]!.tabs.map((tab) => tab.thread)).toEqual([second]);
  expect(store.getState().storageRevision).toBe(1);
  store.getState().refreshFromStorage();
  expect(store.getState().storageRevision).toBe(1);
});
