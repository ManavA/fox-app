import { DraftId } from "../composerDraftStore";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { balanceWorkspacePanes, workspaceDisplayTree } from "./workspacePaneSizing";
import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { layoutPanes, paneIds } from "../panes/paneTree";
import {
  addWorkspacePalettePane,
  closeWorkspaceTab,
  closeWorkspaceTabs,
  EMPTY_WORKSPACE_LAYOUT,
  openWorkspaceTab,
  openWorkspaceTerminalTab,
  reopenWorkspaceTab,
  retargetWorkspaceDraft,
  updateWorkspaceTab,
  setWorkspaceSecondPane,
  workspaceMainTerminalId,
  workspaceTabFocus,
} from "./workspaceLayout";

const env = EnvironmentId.make("local");
const projectId = ProjectId.make("project");
const project = { environmentId: env, projectId };
const first = { environmentId: env, threadId: ThreadId.make("first") };
const second = { environmentId: env, threadId: ThreadId.make("second") };

describe("workspace layout", () => {
  it("defaults to the tabbed window", () => {
    expect(DEFAULT_CLIENT_SETTINGS.windowLayout).toBe("tabs");
  });

  it("creates one chat per tab and keeps spaces separate by environment", () => {
    const remote = EnvironmentId.make("remote");
    const local = openWorkspaceTab(EMPTY_WORKSPACE_LAYOUT, project, first);
    const layout = openWorkspaceTab(
      local,
      { ...project, environmentId: remote },
      {
        ...first,
        environmentId: remote,
      },
    );
    expect(layout.spaces.map((space) => space.project)).toEqual([
      project,
      { ...project, environmentId: remote },
    ]);
    const tab = layout.spaces[0]!.tabs[0]!;
    expect(paneIds(tab.root)).toEqual(["chat"]);
    expect(tab.panes.chat).toEqual({ kind: "chat", thread: first });
    expect(openWorkspaceTab(local, project, first)).toBe(local);
  });

  it("opens a full-size terminal in a distinct tab and restores its selection after closing", () => {
    const chat = openWorkspaceTab(EMPTY_WORKSPACE_LAYOUT, project, first);
    const layout = openWorkspaceTerminalTab(chat, project, second, "terminal");
    const space = layout.spaces[0]!;
    const tab = space.tabs[1]!;
    expect(space.activeTab).toBe(tab.id);
    expect(tab.panes.beside).toEqual({ kind: "terminal", thread: second, terminalId: "terminal" });
    expect(workspaceTabFocus(tab).paneId).toBe("beside");
    expect(tab.zoomed).toBe(true);
    const reopened = reopenWorkspaceTab(closeWorkspaceTab(layout, project, tab.id));
    expect(reopened.spaces[0]?.tabs[1]).toEqual(tab);
  });

  it("replaces the second pane and toggles the same pane off", () => {
    const [tab] = openWorkspaceTab(EMPTY_WORKSPACE_LAYOUT, project, first).spaces[0]!.tabs;
    const terminal = setWorkspaceSecondPane(tab!, { kind: "terminal", thread: first });
    const files = { kind: "files", thread: first } as const;
    const replaced = setWorkspaceSecondPane(terminal, files);
    expect(paneIds(replaced.root)).toEqual(["chat", "beside"]);
    expect(replaced.panes.beside).toEqual(files);
    expect(paneIds(setWorkspaceSecondPane(replaced, files).root)).toEqual(["chat"]);
  });

  it("moves focus and the address from a side chat to a new special pane", () => {
    const [tab] = openWorkspaceTab(EMPTY_WORKSPACE_LAYOUT, project, first).spaces[0]!.tabs;
    const sideChat = addWorkspacePalettePane(
      tab!,
      "side",
      { kind: "chat", thread: second },
      "horizontal",
    );
    expect(workspaceTabFocus(sideChat)).toEqual({ paneId: "side", address: second });

    const terminal = { kind: "terminal", thread: first } as const;
    const split = setWorkspaceSecondPane(sideChat, terminal);
    expect(workspaceTabFocus(split)).toEqual({ paneId: "beside", address: first });
    expect(workspaceTabFocus({ ...split, focusedPane: "side" })).toEqual({
      paneId: "side",
      address: second,
    });
    expect(workspaceTabFocus(setWorkspaceSecondPane(split, terminal))).toEqual({
      paneId: "chat",
      address: first,
    });
  });

  it("keeps the terminal of a terminal tab beside the preview and brings it back", () => {
    const [tab] = openWorkspaceTerminalTab(EMPTY_WORKSPACE_LAYOUT, project, first, "native-codex")
      .spaces[0]!.tabs;
    expect(workspaceMainTerminalId(tab)).toBeUndefined();

    const preview = { kind: "preview", thread: first } as const;
    const split = setWorkspaceSecondPane(tab!, preview);
    expect(split).toMatchObject({ zoomed: false, panes: { beside: preview } });
    expect(workspaceMainTerminalId(split)).toBe("native-codex");

    const closed = setWorkspaceSecondPane(split, preview);
    expect(workspaceMainTerminalId(closed)).toBeUndefined();
    expect(closed).toMatchObject({
      zoomed: true,
      focusedPane: "beside",
      panes: { beside: { kind: "terminal", terminalId: "native-codex" } },
    });
  });

  it("limits palette splits to four panes", () => {
    const [tab] = openWorkspaceTab(EMPTY_WORKSPACE_LAYOUT, project, first).spaces[0]!.tabs;
    const pane = { kind: "chat", thread: second } as const;
    const two = addWorkspacePalettePane(tab!, "second", pane, "horizontal");
    const three = addWorkspacePalettePane(two, "third", pane, "vertical");
    const four = addWorkspacePalettePane(three, "fourth", pane, "horizontal");
    expect(paneIds(four.root)).toEqual(["chat", "second", "third", "fourth"]);
    expect(addWorkspacePalettePane(four, "fifth", pane, "vertical")).toBe(four);
  });

  it("reopens the tab at its former position with the same panes", () => {
    const firstLayout = openWorkspaceTab(EMPTY_WORKSPACE_LAYOUT, project, first);
    const layout = openWorkspaceTab(firstLayout, project, second);
    const [tabA, tabB] = layout.spaces[0]!.tabs;
    const closed = closeWorkspaceTab(layout, project, tabA!.id);
    expect(closed.spaces[0]!.tabs).toEqual([tabB]);
    expect(reopenWorkspaceTab(closed).spaces[0]!.tabs).toEqual([tabA, tabB]);
  });
});

it("fits the panel beside chat without giving up another chat when all three fit", () => {
  const [tab] = openWorkspaceTab(EMPTY_WORKSPACE_LAYOUT, project, first).spaces[0]!.tabs;
  const split = addWorkspacePalettePane(
    tab!,
    "side",
    { kind: "chat", thread: second },
    "horizontal",
  );
  const withFiles = setWorkspaceSecondPane(split, { kind: "files", thread: first });
  const measurePanes = (width: number) => layoutPanes(workspaceDisplayTree(withFiles, width)).panes;
  const wide = measurePanes(1144);
  expect([...wide.keys()]).toEqual(["chat", "beside", "side"]);
  expect(wide.get("chat")!.width * 1144).toBeCloseTo(420);
  expect(wide.get("beside")!.width * 1144).toBeGreaterThanOrEqual(319.5);
  expect([...measurePanes(1000).keys()]).toEqual(["chat", "side"]);

  const equal = (width: number) =>
    layoutPanes(workspaceDisplayTree(balanceWorkspacePanes(withFiles, width), width)).panes;
  expect([...equal(1800).values()].map((pane) => pane.width * 1800)).toEqual(
    Array.from({ length: 3 }, () => expect.closeTo(600)),
  );
  expect(equal(1144).get("chat")!.width * 1144).toBeCloseTo(420);
});

it.each(["same project", "different project"] as const)(
  "keeps the destination chat panes when adopting from the %s",
  (location) => {
    const source =
      location === "same project" ? project : { ...project, projectId: ProjectId.make("source") };
    const draftId = DraftId.make("native-draft");
    const layout = openWorkspaceTerminalTab(
      updateWorkspaceTab(
        openWorkspaceTab(EMPTY_WORKSPACE_LAYOUT, project, first),
        project,
        scopedThreadKey(first),
        (tab) => setWorkspaceSecondPane(tab, { kind: "files", thread: first }),
      ),
      source,
      second,
      "native-tab",
      draftId,
    );
    const existing = layout.spaces[0]!.tabs[0]!;
    const adopted = retargetWorkspaceDraft(layout, draftId, first, project);
    expect(adopted.spaces.flatMap(({ tabs }) => tabs)).toEqual([existing]);
    expect(adopted.spaces[0]?.activeTab).toBe(existing.id);
    expect(adopted.spaces[0]?.tabs[0]).toBe(existing);
  },
);

it("reopens a batch in its original order with its panes intact", () => {
  const third = { ...first, threadId: ThreadId.make("third") };
  const before = openWorkspaceTab(
    openWorkspaceTab(
      openWorkspaceTerminalTab(EMPTY_WORKSPACE_LAYOUT, project, first, "terminal-1"),
      project,
      second,
    ),
    project,
    third,
  );
  const closed = closeWorkspaceTabs(before, project, [
    scopedThreadKey(third),
    scopedThreadKey(first),
  ]);
  expect(closed.spaces[0]?.tabs.map(({ id }) => id)).toEqual([scopedThreadKey(second)]);
  const reopened = reopenWorkspaceTab(closed);
  expect(reopened.spaces[0]?.tabs).toEqual(before.spaces[0]?.tabs);
  expect(reopened.closedTab).toBeNull();
  expect(reopened.closedTabs).toBeUndefined();
});
