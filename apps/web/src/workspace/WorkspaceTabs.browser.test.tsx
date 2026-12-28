import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render } from "../../test/render";
import { WorkspaceTabs } from "./WorkspaceTabs";
import type { WorkspaceTab } from "./workspaceLayout";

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
