import "~/index.css";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DraftId } from "../composerDraftStore";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { useState } from "react";
import { render } from "../../test/render";
import { Sidebar, SidebarProvider, SidebarTrigger } from "../components/ui/sidebar";
import {
  EMPTY_WORKSPACE_LAYOUT,
  moveWorkspaceTab,
  openWorkspaceTab,
  openWorkspaceTerminalTab,
  type WorkspaceTab,
} from "./workspaceLayout";
import { WorkspaceTabs } from "./WorkspaceTabs";
import { WorkspaceTerminalMark } from "./WorkspaceTerminalMark";

const environmentId = EnvironmentId.make("local");
const project = { environmentId, projectId: ProjectId.make("project") };
const layout = Array.from({ length: 18 }, (_, index) => ThreadId.make(`tab-${index}`)).reduce(
  (current, threadId) => openWorkspaceTab(current, project, { environmentId, threadId }),
  EMPTY_WORKSPACE_LAYOUT,
);
const { tabs } = layout.spaces[0]!;

it.each([
  { width: 1387, open: false, nativeInset: 90 },
  { width: 1387, open: true, nativeInset: 90 },
  { width: 1387, open: false, nativeInset: 8 },
  { width: 680, open: true, nativeInset: 90 },
])(
  "keeps the tabs clear of the window controls at $width px",
  async ({ width, open, nativeInset }) => {
    await page.viewport(width, 720);
    await using screen = await render(
      <SidebarProvider
        defaultOpen={open}
        style={{ "--workspace-controls-left": `${nativeInset}px` } as React.CSSProperties}
      >
        <Sidebar />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="workspace-titlebar flex items-end">
            <WorkspaceTabs
              workspaceId="test"
              tabs={tabs}
              active={tabs[0]!.id}
              canReopen={false}
              onSelect={() => {}}
              onClose={() => {}}
              onReopen={() => {}}
              onMove={() => {}}
            />
          </div>
        </div>
        <div
          data-sidebar-control=""
          className="fixed left-(--workspace-controls-left) top-(--workspace-controls-top) flex h-(--workspace-topbar-height) items-center"
        >
          <SidebarTrigger aria-label="Toggle main sidebar" />
        </div>
      </SidebarProvider>,
    );
    const toggle = screen.getByRole("button", { name: "Toggle main sidebar" }).element();
    const tab = screen.getByRole("tab").first().element();
    await vi.waitFor(() => {
      const firstTab = tab.getBoundingClientRect();
      const control = toggle.getBoundingClientRect();
      expect(firstTab.left).toBeGreaterThanOrEqual(control.right);
      expect(firstTab.left).toBeGreaterThanOrEqual(nativeInset);
      const sidebarControl = toggle.closest("[data-sidebar-control]")!;
      const row = sidebarControl.getBoundingClientRect();
      expect((control.top + control.bottom) / 2).toBeCloseTo((row.top + row.bottom) / 2, 0);
    });
  },
);

it("closes the tab reached by keyboard without using its close button", async () => {
  const tabs: WorkspaceTab[] = ["first", "second"].map((id) => ({
    id,
    thread: { environmentId: EnvironmentId.make("test"), threadId: ThreadId.make(id) },
    root: "chat",
    panes: {},
    focusedPane: "chat",
  }));
  const onSelect = vi.fn();
  const onClose = vi.fn();
  await using screen = await render(
    <WorkspaceTabs
      workspaceId="example"
      tabs={tabs}
      active={tabs[0]!.id}
      canReopen={false}
      onSelect={onSelect}
      onClose={onClose}
      onReopen={vi.fn()}
      onMove={vi.fn()}
    />,
  );
  (screen.getByRole("tab", { selected: true }).element() as HTMLElement).focus();
  await userEvent.keyboard("{ArrowRight}");
  expect(onSelect).toHaveBeenCalledWith(tabs[1]);
  await userEvent.keyboard("{Delete}");
  expect(onClose).toHaveBeenCalledWith(tabs[1]);
});

it("moves a tab with the mouse and marks no idle tab", async () => {
  await page.viewport(1280, 720);
  function Tabs() {
    const [layout, setLayout] = useState(() =>
      ["one", "two", "three"].reduce(
        (current, id) =>
          openWorkspaceTab(current, project, { environmentId, threadId: ThreadId.make(id) }),
        EMPTY_WORKSPACE_LAYOUT,
      ),
    );
    const shown = layout.spaces[0]!.tabs;
    return (
      <WorkspaceTabs
        workspaceId="drag"
        tabs={shown}
        active={shown[0]!.id}
        canReopen={false}
        onSelect={() => {}}
        onClose={() => {}}
        onReopen={() => {}}
        onMove={(tab, by) => setLayout((current) => moveWorkspaceTab(current, project, tab.id, by))}
      />
    );
  }
  await using screen = await render(<Tabs />);
  const order = () => [...document.querySelectorAll('[role="tab"]')].map((tab) => tab.id);
  const [first, second, third] = order();
  const tab = (id: string | undefined) => document.getElementById(id!)!;
  expect(tab(first).querySelector("svg")).toBeNull();
  await userEvent.dragAndDrop(screen.getByRole("tab").first(), screen.getByRole("tab").last(), {
    steps: 8,
  });
  await expect.poll(order).toEqual([second, third, first]);
  await expect.element(screen.getByRole("tablist")).toBeVisible();
});

it("shows the native harness name before it reports a title or state", async () => {
  const thread = { environmentId, threadId: ThreadId.make("native-tab") };
  const native = openWorkspaceTerminalTab(
    EMPTY_WORKSPACE_LAYOUT,
    project,
    thread,
    "native-claude-a23c32d7-a8a0-40f2-b453-bfb5c615335d",
  ).spaces[0]!.tabs[0]!;
  await using screen = await render(
    <WorkspaceTabs
      workspaceId="native"
      tabs={[native]}
      active={native.id}
      canReopen={false}
      onSelect={() => {}}
      onClose={() => {}}
      onReopen={() => {}}
      onMove={() => {}}
    />,
  );
  await expect.element(screen.getByRole("tab", { name: "Claude Code", exact: true })).toBeVisible();
});

it("removes the window controls inset when the desktop sidebar returns", async () => {
  await page.viewport(1280, 720);
  await using screen = await render(
    <SidebarProvider style={{ "--workspace-controls-left": "90px" } as React.CSSProperties}>
      <Sidebar />
      <WorkspaceTabs
        workspaceId="resize"
        tabs={tabs}
        active={tabs[0]!.id}
        canReopen={false}
        onSelect={vi.fn()}
        onClose={vi.fn()}
        onReopen={vi.fn()}
        onMove={vi.fn()}
      />
    </SidebarProvider>,
  );
  const strip = screen.getByRole("tablist").element();
  const inset = () =>
    strip.getBoundingClientRect().left - strip.parentElement!.getBoundingClientRect().left;
  await expect.poll(inset).toBeLessThan(10);
  await page.viewport(760, 720);
  await expect.poll(inset).toBeGreaterThan(90);
  await page.viewport(1280, 720);
  await expect.poll(inset).toBeLessThan(10);
});

it("keeps resize observations stable when selecting a different workspace tab", async () => {
  const observe = vi.spyOn(ResizeObserver.prototype, "observe");
  try {
    function Tabs() {
      const [active, setActive] = useState(tabs[0]!.id);
      return (
        <WorkspaceTabs
          workspaceId="stable"
          tabs={tabs}
          active={active}
          canReopen={false}
          onSelect={(tab) => setActive(tab.id)}
          onClose={() => {}}
          onReopen={() => {}}
          onMove={() => {}}
        />
      );
    }
    await using screen = await render(<Tabs />);
    expect(observe).toHaveBeenCalled();
    observe.mockClear();
    await screen.getByRole("tab").nth(1).click();
    await expect.element(screen.getByRole("tab").nth(1)).toHaveAttribute("aria-selected", "true");
    expect(observe).not.toHaveBeenCalled();
  } finally {
    observe.mockRestore();
  }
});

it("shows no program mark for an idle native terminal", async () => {
  await using screen = await render(
    <WorkspaceTerminalMark status={{ state: "idle", kind: null, message: null, progress: null }} />,
  );
  await expect.element(screen.getByRole("img")).not.toBeInTheDocument();
});

it.each([
  { name: "chat", tab: tabs[0]! },
  {
    name: "draft",
    tab: openWorkspaceTab(
      EMPTY_WORKSPACE_LAYOUT,
      project,
      { environmentId, threadId: ThreadId.make("menu-draft") },
      DraftId.make("menu-draft"),
    ).spaces[0]!.tabs[0]!,
  },
  ...["term-1", "native-codex-a23c32d7-a8a0-40f2-b453-bfb5c615335d"].map((terminalId) => ({
    name: terminalId.startsWith("native") ? "native agent terminal" : "terminal",
    tab: openWorkspaceTerminalTab(
      EMPTY_WORKSPACE_LAYOUT,
      project,
      { environmentId, threadId: ThreadId.make("menu-terminal") },
      terminalId,
    ).spaces[0]!.tabs[0]!,
  })),
])("opens the $name tab menu by mouse and keyboard and returns focus", async ({ tab: target }) => {
  const run = vi.fn();
  await using screen = await render(
    <WorkspaceTabs
      workspaceId="context"
      tabs={[target, tabs[1]!]}
      active={target.id}
      canReopen={false}
      onSelect={vi.fn()}
      onClose={vi.fn()}
      onReopen={vi.fn()}
      onMove={vi.fn()}
      tabActions={() => ({
        muted: false,
        unread: false,
        renaming: false,
        enabled: () => true,
        run,
        finishRename: vi.fn(),
      })}
    />,
  );
  const tab = screen.getByRole("tab", { selected: true });
  await tab.click({ button: "right" });
  await expect.element(page.getByRole("menuitem", { name: "Close others" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Mark as unread" }).click();
  expect(run).toHaveBeenCalledWith("workspace.markTabUnread");
  await expect.element(tab).toHaveFocus();

  await userEvent.keyboard("{Shift>}{F10}{/Shift}");
  await expect.element(page.getByRole("menuitem", { name: "Rename" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(tab).toHaveFocus();
});
