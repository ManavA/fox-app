import { useClientSettings } from "../hooks/useSettings";
import { useGT } from "gt-react";
import {
  ArrowLeftIcon,
  CircleAlertIcon,
  CircleDotIcon,
  CircleIcon,
  Undo2Icon,
  XIcon,
} from "lucide-react";
import {
  useLayoutEffect,
  useRef,
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { observeResize } from "../lib/observeResize";
import { AGENT_TERMINAL_ID } from "@t3tools/contracts/terminal";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { textDirection } from "../textDirection";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import { useQuietThreadShell } from "../state/entities";
import { useWorkspaceTerminal, WorkspaceTerminalMark } from "./WorkspaceTerminalMark";
import { readLocalApi } from "../localApi";
import type { WorkspaceTab } from "./workspaceLayout";

function tabIds(workspaceId: string, tabId: string) {
  const key = workspaceId + "-" + encodeURIComponent(tabId);
  return { tab: key + "-tab", panel: key + "-panel" };
}

export function WorkspaceTabPanel({
  workspaceId,
  tabId,
  hideTab,
  ...props
}: ComponentProps<"div"> & {
  readonly workspaceId: string;
  readonly tabId: string;
  readonly hideTab?: boolean;
}) {
  const ids = tabIds(workspaceId, tabId);
  return (
    <div
      {...props}
      id={ids.panel}
      role={hideTab ? undefined : "tabpanel"}
      aria-labelledby={hideTab ? undefined : ids.tab}
    />
  );
}

export function WorkspaceChatPane({
  thread,
  focused,
  back,
  onFocusPane,
  onClose,
  children,
}: {
  readonly thread: ScopedThreadRef;
  readonly focused: boolean;
  readonly back?: boolean;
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
      data-focused-workspace-pane={focused || undefined}
      onPointerDownCapture={onFocusPane}
      onFocusCapture={onFocusPane}
      className="workspace-pane flex h-full min-w-0 flex-col overflow-hidden border-s border-border"
    >
      <header className="flex min-h-8 shrink-0 items-center justify-between border-b border-border bg-card px-3 text-xs font-medium">
        <span className="min-w-0 truncate" dir={textDirection(title)}>
          {title}
        </span>
        <button
          type="button"
          aria-label={back ? undefined : gt`Close ${{ title }}`}
          onClick={onClose}
          className="grid min-h-7 min-w-7 shrink-0 place-items-center rounded-sm text-muted-foreground hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-11 pointer-coarse:min-w-11"
        >
          {back ? (
            <span className="flex items-center gap-1">
              <ArrowLeftIcon aria-hidden className="size-3.5" />
              {gt`Back`}
            </span>
          ) : (
            <XIcon aria-hidden className="size-3.5" />
          )}
        </button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
    </section>
  );
}

function WorkspaceTabItem({
  terminalIndex,
  workspaceId,
  tab,
  selected,
  onSelect,
  onClose,
  onCloseUnused,
  onKeyDown,
}: {
  readonly terminalIndex?: number;
  readonly workspaceId: string;
  readonly tab: WorkspaceTab;
  readonly selected: boolean;
  readonly onSelect: () => void;
  readonly onClose: () => void;
  readonly onCloseUnused?: (() => void) | undefined;
  readonly onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
}) {
  const gt = useGT();
  const ids = tabIds(workspaceId, tab.id);
  const shell = useQuietThreadShell(tab.draftId === undefined ? tab.thread : null);
  const terminal = useWorkspaceTerminal(tab.thread, tab.terminalTabId);
  const chatTitle = tab.draftId === undefined ? (shell?.title ?? gt`Chat`) : gt`New chat`;
  const title =
    tab.terminalTabId === AGENT_TERMINAL_ID ? chatTitle : (terminal?.title ?? chatTitle);
  const status = shell ? resolveThreadListStatus(shell) : "ready";
  const working = status === "working" || status === "preparing";
  const attention =
    status === "approval" || status === "input" || status === "action" || status === "request";
  const warning = attention || status === "failed" || status === "offline" || status === "limited";
  const Mark = working ? CircleDotIcon : warning ? CircleAlertIcon : CircleIcon;
  return (
    <div
      role="presentation"
      data-selected={selected || undefined}
      className="group/tab flex min-w-0 shrink-0 items-center rounded-t-md border border-transparent bg-card text-xs hover:border-input data-selected:border-input data-selected:border-b-background data-selected:bg-background"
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
        onContextMenu={
          terminal && onCloseUnused
            ? (event) => {
                const api = readLocalApi();
                if (!api) return;
                event.preventDefault();
                const keyboard = event.clientX === 0 && event.clientY === 0;
                const bounds = event.currentTarget.getBoundingClientRect();
                const position = keyboard
                  ? { x: bounds.left, y: bounds.bottom }
                  : { x: event.clientX, y: event.clientY };
                void api.contextMenu
                  .show(
                    [{ id: "close-unused", label: gt`Close unused tabs` }],
                    position,
                    keyboard ? "keyboard" : "mouse",
                  )
                  .then((action) => {
                    if (action === "close-unused") onCloseUnused();
                  });
              }
            : undefined
        }
        className="flex min-h-(--workspace-tab-height) max-w-52 items-center gap-2 rounded-t-md px-3 text-muted-foreground hover:text-foreground aria-selected:font-semibold aria-selected:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        {terminal ? (
          <WorkspaceTerminalMark status={terminal.status} />
        ) : (
          <Mark
            className={
              working
                ? "size-3.5 shrink-0 text-ring"
                : warning
                  ? "size-3.5 shrink-0 text-foreground"
                  : "size-3.5 shrink-0 text-icon-muted"
            }
            aria-hidden
          />
        )}
        <span className="truncate" dir={textDirection(title)}>
          {terminalIndex !== undefined ? `${terminalIndex}:` : null}
          {title}
        </span>
        {!terminal && working ? <span className="sr-only">{gt`Working`}</span> : null}
        {terminal?.status?.state === "blocked" || (!terminal && attention) ? (
          <span className="sr-only">{gt`Needs you`}</span>
        ) : null}
      </button>
      <button
        type="button"
        aria-label={gt`Close ${{ title }}`}
        onClick={onClose}
        className="me-1 grid size-7 place-items-center rounded-sm text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-ring group-focus-within/tab:opacity-100 group-hover/tab:opacity-100 group-data-selected/tab:opacity-100 pointer-coarse:size-11"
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
  onCloseUnused,
  onReopen,
  onMove,
  newTab,
}: {
  readonly workspaceId: string;
  readonly tabs: readonly WorkspaceTab[];
  readonly active: string;
  readonly canReopen: boolean;
  readonly newTab?: ReactNode;
  readonly onSelect: (tab: WorkspaceTab) => void;
  readonly onClose: (tab: WorkspaceTab) => void;
  readonly onCloseUnused?: (() => void) | undefined;
  readonly onReopen: () => void;
  readonly onMove: (tab: WorkspaceTab, by: -1 | 1) => void;
}) {
  const gt = useGT();
  const terminal = useClientSettings((settings) => settings.look === "terminal");
  const strip = useRef<HTMLDivElement>(null);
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
    if (event.key === "Delete") {
      event.preventDefault();
      const buttons = event.currentTarget
        .closest('[role="tablist"]')
        ?.querySelectorAll<HTMLElement>('[role="tab"]');
      (buttons?.item(index + 1) ?? buttons?.item(index - 1))?.focus();
      onClose(tabs[index]!);
      return;
    }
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
    <div className="flex min-h-(--workspace-topbar-height) min-w-0 flex-1 items-end gap-1 workspace-tab-titlebar">
      <div
        role="tablist"
        data-workspace-tab-strip=""
        data-terminal-tabs={terminal ? tabs.length : undefined}
        aria-label={gt`Workspace tabs`}
        ref={strip}
        className="workspace-tabs-scroll flex min-w-0 items-end gap-1 overflow-x-auto overflow-y-hidden pt-1"
      >
        {tabs.map((tab, index) => (
          <WorkspaceTabItem
            key={tab.id}
            workspaceId={workspaceId}
            tab={tab}
            {...(terminal && tabs.length > 1 ? { terminalIndex: index + 1 } : {})}
            selected={tab.id === active}
            onSelect={() => onSelect(tab)}
            onClose={() => onClose(tab)}
            onCloseUnused={onCloseUnused}
            onKeyDown={(event) => handleKey(event, index)}
          />
        ))}
      </div>
      {newTab ? (
        <div className="flex h-[calc(var(--workspace-tab-height)+2px)] shrink-0 items-center">
          {newTab}
        </div>
      ) : null}
      {canReopen ? (
        <button
          type="button"
          aria-label={gt`Reopen tab`}
          onClick={onReopen}
          className="m-1 grid size-7 shrink-0 place-items-center rounded-md border border-input bg-card text-foreground hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:size-11"
        >
          <Undo2Icon className="size-4" aria-hidden />
        </button>
      ) : null}
    </div>
  );
}
