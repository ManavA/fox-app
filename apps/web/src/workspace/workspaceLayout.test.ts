import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { paneIds } from "../panes/paneTree";
import {
  addWorkspacePalettePane,
  closeWorkspaceTab,
  EMPTY_WORKSPACE_LAYOUT,
  openWorkspaceTab,
  reopenWorkspaceTab,
  setWorkspaceSecondPane,
} from "./workspaceLayout";

const env = EnvironmentId.make("local");
const projectId = ProjectId.make("project");
const project = { environmentId: env, projectId };
const first = { environmentId: env, threadId: ThreadId.make("first") };
const second = { environmentId: env, threadId: ThreadId.make("second") };

describe("workspace layout", () => {
  it("defaults to the classic window", () => {
    expect(DEFAULT_CLIENT_SETTINGS.windowLayout).toBe("classic");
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

  it("replaces the second pane and toggles the same pane off", () => {
    const [tab] = openWorkspaceTab(EMPTY_WORKSPACE_LAYOUT, project, first).spaces[0]!.tabs;
    const terminal = setWorkspaceSecondPane(tab!, { kind: "terminal", thread: first });
    const files = { kind: "files", thread: first } as const;
    const replaced = setWorkspaceSecondPane(terminal, files);
    expect(paneIds(replaced.root)).toEqual(["chat", "beside"]);
    expect(replaced.panes.beside).toEqual(files);
    expect(paneIds(setWorkspaceSecondPane(replaced, files).root)).toEqual(["chat"]);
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
