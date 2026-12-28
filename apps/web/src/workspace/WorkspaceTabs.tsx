import { useGT } from "gt-react";
import { Undo2Icon, XIcon } from "lucide-react";
import {
  useLayoutEffect,
  useRef,
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { observeResize } from "../lib/observeResize";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { textDirection } from "../textDirection";
import { useQuietThreadShell } from "../state/entities";
import type { WorkspaceTab } from "./workspaceLayout";

function tabIds(workspaceId: string, tabId: string) {
  const key = workspaceId + "-" + encodeURIComponent(tabId);
  return { tab: key + "-tab", panel: key + "-panel" };
}

export function WorkspaceTabPanel({
  workspaceId,
  tabId,
  ...props
}: ComponentProps<"div"> & { readonly workspaceId: string; readonly tabId: string }) {
  const ids = tabIds(workspaceId, tabId);
  return <div {...props} id={ids.panel} role="tabpanel" aria-labelledby={ids.tab} />;
}

export function WorkspaceChatPane({
  thread,
  onFocusPane,
  onClose,
  children,
}: {
  readonly thread: ScopedThreadRef;
  readonly onFocusPane: () => void;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const title = useQuietThreadShell(thread)?.title ?? gt`Chat`;
  return (
    <section
      aria-label={title}
      data-side-chat-pane={thread.threadId}
      onPointerDownCapture={onFocusPane}
      onFocusCapture={onFocusPane}
      className="flex h-full min-w-0 flex-col overflow-hidden border-s border-border"
    >
      <header className="flex min-h-8 shrink-0 items-center justify-between border-b border-border px-2 font-mono text-xs">
        <span className="min-w-0 truncate" dir={textDirection(title)}>
          {title}
        </span>
        <button
          type="button"
          aria-label={gt`Close ${{ title }}`}
          onClick={onClose}
          className="shrink-0 p-1 text-muted-foreground hover:text-foreground focus-visible:outline-ring"
        >
          <XIcon aria-hidden className="size-3.5" />
        </button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
    </section>
  );
}

function WorkspaceTabItem({
  workspaceId,
  tab,
  selected,
  onSelect,
  onClose,
  onKeyDown,
}: {
  readonly workspaceId: string;
  readonly tab: WorkspaceTab;
  readonly selected: boolean;
  readonly onSelect: () => void;
  readonly onClose: () => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
}) {
  const gt = useGT();
  const ids = tabIds(workspaceId, tab.id);
  const shell = useQuietThreadShell(tab.draftId === undefined ? tab.thread : null);
  const title = tab.draftId === undefined ? (shell?.title ?? gt`Chat`) : gt`New thread`;
  return (
    <div
      role="presentation"
      className="flex min-w-0 shrink-0 items-center border-e border-border font-mono text-xs"
    >
      <button
        type="button"
        role="tab"
        id={ids.tab}
        aria-controls={ids.panel}
        aria-selected={selected}
        tabIndex={selected ? 0 : -1}
        onClick={onSelect}
        onKeyDown={onKeyDown}
        className="max-w-52 truncate px-2 py-1.5 text-muted-foreground hover:text-foreground aria-selected:text-foreground focus-visible:outline-ring"
      >
        {title}
      </button>
      <button
        type="button"
        aria-label={gt`Close ${{ title }}`}
        onClick={onClose}
        className="me-1 p-1 text-muted-foreground hover:text-foreground focus-visible:outline-ring"
      >
        <XIcon className="size-3.5" aria-hidden />
      </button>
    </div>
  );
}

export function WorkspaceTabs({
  workspaceId,
  tabs,
  active,
  canReopen,
  onSelect,
  onClose,
  onReopen,
  onMove,
}: {
  readonly workspaceId: string;
  readonly tabs: readonly WorkspaceTab[];
  readonly active: string;
  readonly canReopen: boolean;
  readonly onSelect: (tab: WorkspaceTab) => void;
  readonly onClose: (tab: WorkspaceTab) => void;
  readonly onReopen: () => void;
  readonly onMove: (tab: WorkspaceTab, by: -1 | 1) => void;
}) {
  const gt = useGT();
  const strip = useRef<HTMLDivElement>(null);
  const titlebar = (node: HTMLDivElement | null) => {
    const wrapper = node?.closest("[data-slot=sidebar-wrapper]");
    const gap = wrapper?.querySelector("[data-slot=sidebar-gap]");
    if (!node || !wrapper) return;
    const update = () => {
      const width = gap?.getBoundingClientRect().width ?? 0;
      node.style.setProperty("--workspace-sidebar-gap-width", `${width}px`);
    };
    update();
    return gap ? observeResize(gap, update) : undefined;
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the scroll viewport aligned with the selected tab and its overflow edges
  useLayoutEffect(() => {
    const node = strip.current;
    if (node === null || tabs.length === 0) return;
    const selected = node.ownerDocument.getElementById(
      tabIds(workspaceId, active).tab,
    )?.parentElement;
    const fade = () => {
      const rect = node.getBoundingClientRect();
      const first = node.firstElementChild?.getBoundingClientRect();
      const last = node.lastElementChild?.getBoundingClientRect();
      const left = first && last && Math.min(first.left, last.left) < rect.left - 1;
      const right = first && last && Math.max(first.right, last.right) > rect.right + 1;
      node.style.setProperty("--tab-fade-left", left ? "10px" : "0px");
      node.style.setProperty("--tab-fade-right", right ? "10px" : "0px");
    };
    const reveal = () => {
      if (selected) {
        const viewport = node.getBoundingClientRect();
        const tab = selected.getBoundingClientRect();
        const inset = node.scrollWidth > node.clientWidth ? 10 : 0;
        const left = tab.left - viewport.left - inset;
        const right = tab.right - viewport.right + inset;
        const delta = left < 0 ? left : Math.max(0, right);
        if (delta !== 0) node.scrollBy({ left: delta });
      }
      fade();
    };
    const wheel = (event: WheelEvent) => {
      if (
        event.ctrlKey ||
        event.deltaX !== 0 ||
        event.deltaY === 0 ||
        node.scrollWidth <= node.clientWidth
      )
        return;
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? node.clientWidth : 1;
      node.scrollBy({ left: event.deltaY * unit });
    };
    node.addEventListener("scroll", fade, { passive: true });
    node.addEventListener("wheel", wheel, { passive: false });
    const stop = observeResize([node, ...node.children], reveal);
    reveal();
    return () => {
      stop();
      node.removeEventListener("scroll", fade);
      node.removeEventListener("wheel", wheel);
    };
  }, [active, tabs, workspaceId]);

  const handleKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    if (!step) return;
    event.preventDefault();
    if (event.altKey) {
      onMove(tabs[index]!, step);
      return;
    }
    const next = (index + step + tabs.length) % tabs.length;
    onSelect(tabs[next]!);
    event.currentTarget
      .closest('[role="tablist"]')
      ?.querySelectorAll<HTMLElement>('[role="tab"]')
      .item(next)
      ?.focus();
  };
  return (
    <div
      ref={titlebar}
      className="flex min-h-(--workspace-topbar-height) min-w-0 flex-1 workspace-tab-titlebar"
    >
      <div
        role="tablist"
        data-workspace-tab-strip=""
        aria-label={gt`Workspace tabs`}
        ref={strip}
        className="workspace-tabs-scroll flex min-w-0 flex-1 items-center overflow-x-auto overflow-y-hidden"
      >
        {tabs.map((tab, index) => (
          <WorkspaceTabItem
            key={tab.id}
            workspaceId={workspaceId}
            tab={tab}
            selected={tab.id === active}
            onSelect={() => onSelect(tab)}
            onClose={() => onClose(tab)}
            onKeyDown={(event) => handleKey(event, index)}
          />
        ))}
      </div>
      {canReopen ? (
        <button
          type="button"
          aria-label={gt`Reopen tab`}
          onClick={onReopen}
          className="px-2 text-muted-foreground hover:text-foreground focus-visible:outline-ring"
        >
          <Undo2Icon className="size-4" aria-hidden />
        </button>
      ) : null}
    </div>
  );
}
