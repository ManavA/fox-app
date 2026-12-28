import "~/index.css";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../test/render";
import { Sidebar, SidebarProvider, SidebarTrigger } from "../components/ui/sidebar";
import { EMPTY_WORKSPACE_LAYOUT, openWorkspaceTab } from "./workspaceLayout";
import { WorkspaceTabs } from "./WorkspaceTabs";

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
          <div className="flex items-center">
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
        <div className="fixed left-(--workspace-controls-left) top-0 flex h-(--workspace-topbar-height) items-center">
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
      expect(
        Math.abs((firstTab.top + firstTab.bottom - control.top - control.bottom) / 2),
      ).toBeLessThan(2);
    });
  },
);
