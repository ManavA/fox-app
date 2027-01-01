import {
  liveLineText,
  useActivityLinesSupported,
  useAgentActivity,
} from "../components/AgentActivityLine";
import { agentWorkingSince, describeChatAttention } from "../state/agentList";
import { attentionReasonLabel } from "../state/attention.logic";
import { useMotionSortable } from "../hooks/useMotionSortable";
import { WORKSPACE_TAB_COMMANDS, type WorkspaceTabCommand } from "@t3tools/contracts/keybindings";
import { TabNameInput } from "../components/TabNameInput";
import { workspaceTabMenuLabels } from "./workspaceTabCommands";
import { BellOffIcon, CircleCheckIcon } from "lucide-react";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { useAttentionItem } from "../state/attention";
import { useClientSettings } from "../hooks/useSettings";
import { useGT, useMessages } from "gt-react";
import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToHorizontalAxis, restrictToParentElement } from "@dnd-kit/modifiers";
import { horizontalListSortingStrategy, SortableContext } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ArrowLeftIcon, ChevronDownIcon, CircleAlertIcon, Undo2Icon, XIcon } from "lucide-react";
import {
  useId,
  useLayoutEffect,
  useRef,
  type ComponentProps,
  type KeyboardEvent,
  type PointerEventHandler,
  type ReactNode,
  type Ref,
} from "react";
import { useStableCallback } from "../hooks/useStableCallback";
import { observeResize } from "../lib/observeResize";
import { AGENT_TERMINAL_ID } from "@t3tools/contracts/terminal";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { textDirection } from "../textDirection";
import {
  hasUnseenCompletion,
  resolveThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import { useQuietThreadShell } from "../state/entities";
import { useWorkspaceTerminal, WorkspaceTerminalMark } from "./WorkspaceTerminalMark";
import { Button } from "../components/ui/button";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../components/ui/menu";
import { cn } from "../lib/utils";
import { WorkingMark } from "../components/ui/working-mark";
import { glideProps } from "../motion";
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
  detailsRef,
  detailsButtonRef,
  children,
}: {
  readonly thread: ScopedThreadRef;
  readonly focused: boolean;
  readonly back?: boolean;
  readonly onFocusPane: () => void;
  readonly onClose: () => void;
  readonly detailsRef?: Ref<HTMLDivElement>;
  readonly detailsButtonRef?: Ref<HTMLDivElement>;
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
      <header
        data-calm=""
        className="@container flex min-h-8 shrink-0 items-center gap-1 border-b border-border bg-card px-3 text-xs font-medium"
      >
        <span className="min-w-0 truncate" dir={textDirection(title)}>
          {title}
        </span>
        <div ref={detailsButtonRef} data-calm-reveal="" className="ms-auto" />
        <button
          type="button"
          aria-label={back ? undefined : gt`Close ${{ title }}`}
          data-tour={back ? "pane-back" : undefined}
          onClick={onClose}
          data-calm-reveal=""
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
      <div ref={detailsRef} className="shrink-0" />
      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
    </section>
  );
}

/** Mounted only while the hint is open, so a busy agent does not redraw its tab. */
function WorkingHint({
  threadRef,
  since,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly since: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const supported = useActivityLinesSupported(threadRef.environmentId);
  const line = useAgentActivity(supported ? threadRef : null, since);
  return (
    <span className="line-clamp-2 max-w-80 wrap-anywhere" dir="auto">
      {line === null ? gt`Working` : liveLineText(line, m)}
    </span>
  );
}

function useWorkspaceTabTitle(tab: WorkspaceTab | undefined, selected = false) {
  const gt = useGT();
  const shell = useQuietThreadShell(tab?.draftId === undefined ? (tab?.thread ?? null) : null);
  const terminal = useWorkspaceTerminal(tab?.thread ?? null, tab?.terminalTabId, selected);
  const chatTitle =
    tab?.draftId === undefined ? (shell?.title ?? gt`Chat`) : (tab.draftTitle ?? gt`New chat`);
  const title =
    tab?.terminalTabId === AGENT_TERMINAL_ID ? chatTitle : (terminal?.title ?? chatTitle);
  return { title, shell, terminal };
}

export interface WorkspaceTabActions {
  readonly muted: boolean;
  readonly unread: boolean;
  readonly renaming: boolean;
  readonly enabled: (command: WorkspaceTabCommand) => boolean;
  readonly run: (command: WorkspaceTabCommand) => void;
  readonly finishRename: (name: string | null) => void;
}

function WorkspaceTabItem({
  terminalIndex,
  workspaceId,
  tab,
  selected,
  onSelect,
  onClose,
  actions,
  onCloseUnused,
  onKeyDown,
}: {
  readonly terminalIndex?: number;
  readonly workspaceId: string;
  readonly tab: WorkspaceTab;
  readonly selected: boolean;
  readonly onSelect: () => void;
  readonly onClose: () => void;
  readonly actions?: WorkspaceTabActions | undefined;
  readonly onCloseUnused?: (() => void) | undefined;
  readonly onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
}) {
  const gt = useGT();
  const ids = tabIds(workspaceId, tab.id);
  const { title, shell, terminal } = useWorkspaceTabTitle(tab, selected);
  const m = useMessages();
  const chatAttention = useAttentionItem(tab.thread);
  const terminalAttention = useAttentionItem(
    tab.terminalTabId === undefined ? null : tab.thread,
    tab.terminalTabId,
  );
  const item = terminal ? terminalAttention : chatAttention;
  const reason =
    item === undefined
      ? undefined
      : terminal || !shell
        ? attentionReasonLabel(item.reason, item.name, m, item.computer, item.stopReason)
        : describeChatAttention(item, shell, m);
  const status = shell ? resolveThreadListStatus(shell) : "ready";
  const working = status === "working" || status === "preparing";
  const unread =
    !selected && (actions?.unread || (!terminal && shell && hasUnseenCompletion(shell)));
  const { listeners, setNodeRef, transform, transition, isDragging } = useMotionSortable({
    id: tab.id,
  });
  const since = !terminal && working && shell ? agentWorkingSince(shell) : null;
  const hint =
    reason ??
    (!terminal && working ? (
      since !== null && tab.thread ? (
        <WorkingHint threadRef={tab.thread} since={since} />
      ) : (
        gt`Working`
      )
    ) : undefined);
  const showMenu = async (button: HTMLButtonElement, position?: { x: number; y: number }) => {
    const bounds = button.getBoundingClientRect();
    const items = WORKSPACE_TAB_COMMANDS.flatMap((command) => {
      if (command === "workspace.closeUnusedTabs" && !terminal) return [];
      const enabled =
        actions?.enabled(command) ??
        (command === "workspace.closeTab" ||
          (command === "workspace.closeUnusedTabs" && onCloseUnused !== undefined));
      if (command === "workspace.closeUnusedTabs" && !enabled) return [];
      return [
        {
          id: command,
          label:
            command === "workspace.muteTab" && actions?.muted
              ? gt`Unmute`
              : m(workspaceTabMenuLabels[command]),
          disabled: !enabled,
          separatorBefore: command === "workspace.closeTab",
        },
      ];
    });
    const choice = await readLocalApi()?.contextMenu.show(
      items,
      position ?? { x: bounds.left, y: bounds.bottom },
      position ? "mouse" : "keyboard",
    );
    if (button.isConnected) button.focus({ preventScroll: true });
    if (choice && actions) actions.run(choice);
    else if (choice === "workspace.closeTab") onClose();
    else if (choice === "workspace.closeUnusedTabs") onCloseUnused?.();
  };
  return (
    <div
      ref={setNodeRef}
      role="presentation"
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn("relative min-w-0 shrink-0", isDragging && "z-10 opacity-90")}
      {...glideProps(`tab:${tab.id}`, { entry: "appear" })}
    >
      {selected ? (
        <span
          aria-hidden
          data-tab-surface=""
          className="absolute inset-0 rounded-md bg-sidebar-row-selected"
          {...glideProps("tab-surface", { resize: true })}
        />
      ) : null}
      <div
        role="presentation"
        data-selected={selected || undefined}
        ref={terminal?.observeTitle}
        className="group/tab relative flex min-w-0 shrink-0 items-center rounded-md text-xs not-data-selected:hover:bg-sidebar-row-hover forced-colors:data-selected:outline-2 forced-colors:data-selected:-outline-offset-2"
      >
        <SharedTooltipTrigger
          label={hint}
          disabled={hint === undefined || isDragging}
          render={
            <button
              type="button"
              role="tab"
              id={ids.tab}
              aria-controls={ids.panel}
              aria-haspopup="menu"
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              onPointerDown={listeners?.onPointerDown as PointerEventHandler | undefined}
              onClick={onSelect}
              onKeyDown={(event) => {
                if ((event.shiftKey && event.key === "F10") || event.key === "ContextMenu") {
                  event.preventDefault();
                  event.stopPropagation();
                  void showMenu(event.currentTarget);
                } else {
                  onKeyDown(event);
                }
              }}
              onContextMenu={(event) => {
                event.preventDefault();
                void showMenu(
                  event.currentTarget,
                  event.clientX || event.clientY
                    ? { x: event.clientX, y: event.clientY }
                    : undefined,
                );
              }}
              className="flex min-h-(--workspace-tab-height) max-w-52 items-center gap-2 rounded-md ps-3 pe-1 text-muted-foreground hover:text-foreground aria-selected:font-medium aria-selected:text-sidebar-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
            />
          }
        >
          {reason !== undefined ? (
            <CircleAlertIcon aria-hidden className="size-3.5 shrink-0 text-warning-foreground" />
          ) : terminal?.status && terminal.status.state !== "idle" ? (
            <WorkspaceTerminalMark status={terminal.status} />
          ) : !terminal && working ? (
            <WorkingMark />
          ) : unread ? (
            <CircleCheckIcon
              role="img"
              aria-label={gt`Unread`}
              className="size-3.5 shrink-0 text-success-foreground"
            />
          ) : null}
          {actions?.muted ? (
            <BellOffIcon role="img" aria-label={gt`Muted`} className="size-3.5 shrink-0" />
          ) : null}
          <span className={actions?.renaming ? "sr-only" : "truncate"} dir={textDirection(title)}>
            {terminalIndex !== undefined ? `${terminalIndex}:` : null}
            {title}
          </span>
          {!terminal && working ? <span className="sr-only">{gt`Working`}</span> : null}
          {reason !== undefined ? <span className="sr-only">{reason}</span> : null}
        </SharedTooltipTrigger>
        {actions?.renaming ? (
          <TabNameInput
            label={gt`Tab name`}
            name={title}
            className="w-32"
            onFinish={(name) => actions.finishRename(name === title ? null : name)}
          />
        ) : null}
        <button
          type="button"
          aria-label={gt`Close ${{ title }}`}
          onClick={onClose}
          className="me-1 grid size-7 place-items-center rounded-sm text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-ring group-focus-within/tab:opacity-100 group-hover/tab:opacity-100 pointer-coarse:group-data-selected/tab:opacity-100 pointer-coarse:size-11"
        >
          <XIcon className="size-3.5" aria-hidden />
        </button>
      </div>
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
  tabActions,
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
  readonly tabActions?: ((tab: WorkspaceTab) => WorkspaceTabActions) | undefined;
  readonly onCloseUnused?: (() => void) | undefined;
  readonly onReopen: () => void;
  readonly onMove: (tab: WorkspaceTab, by: number) => void;
}) {
  const gt = useGT();
  const terminal = useClientSettings((settings) => settings.look === "terminal");
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const handleDragEnd = ({ active: dragged, over }: DragEndEvent) => {
    if (over === null || dragged.id === over.id) return;
    const from = tabs.findIndex((tab) => tab.id === dragged.id);
    const to = tabs.findIndex((tab) => tab.id === over.id);
    if (from !== -1 && to !== -1) onMove(tabs[from]!, to - from);
  };
  const strip = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const fade = useStableCallback(() => {
    const node = strip.current;
    const row = content.current;
    if (!node || !row) return;
    const viewport = node.getBoundingClientRect();
    const bounds = row.getBoundingClientRect();
    node.style.setProperty("--tab-fade-left", bounds.left < viewport.left - 1 ? "10px" : "0px");
    node.style.setProperty("--tab-fade-right", bounds.right > viewport.right + 1 ? "10px" : "0px");
  });
  const reveal = useStableCallback((selectedId?: string) => {
    const node = strip.current;
    if (!node) return;
    const selected = node.ownerDocument.getElementById(
      selectedId ?? tabIds(workspaceId, active).tab,
    )?.parentElement;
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
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes the viewport and total tab width independently of selection
  useLayoutEffect(() => {
    const node = strip.current;
    const row = content.current;
    if (!node || !row) return;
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
    const stop = observeResize([node, row], () => reveal());
    return () => {
      stop();
      node.removeEventListener("scroll", fade);
      node.removeEventListener("wheel", wheel);
    };
  }, [fade, reveal]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the active tab into view after selection or reorder
  useLayoutEffect(() => {
    if (tabs.length > 0) reveal(tabIds(workspaceId, active).tab);
  }, [active, tabs, workspaceId, reveal]);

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
    <div className="flex min-h-(--workspace-topbar-height) min-w-0 flex-1 items-center gap-1 ps-2 workspace-tab-titlebar">
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        modifiers={[restrictToHorizontalAxis, restrictToParentElement]}
        onDragEnd={handleDragEnd}
      >
        <SortableContext items={tabs.map((tab) => tab.id)} strategy={horizontalListSortingStrategy}>
          <div
            role="tablist"
            data-workspace-tab-strip=""
            {...glideProps("tabs")}
            data-terminal-tabs={terminal ? tabs.length : undefined}
            aria-label={gt`Workspace tabs`}
            ref={strip}
            className="workspace-tabs-scroll relative min-w-0 overflow-x-auto overflow-y-hidden"
          >
            <div ref={content} className="flex w-max items-center gap-1">
              {tabs.map((tab, index) => (
                <WorkspaceTabItem
                  key={tab.id}
                  workspaceId={workspaceId}
                  tab={tab}
                  {...(terminal && tabs.length > 1 ? { terminalIndex: index + 1 } : {})}
                  selected={tab.id === active}
                  onSelect={() => onSelect(tab)}
                  onClose={() => onClose(tab)}
                  actions={tabActions?.(tab)}
                  onCloseUnused={onCloseUnused}
                  onKeyDown={(event) => handleKey(event, index)}
                />
              ))}
            </div>
          </div>
        </SortableContext>
      </DndContext>
      {newTab ? <div className="flex shrink-0 text-muted-foreground">{newTab}</div> : null}
      {canReopen ? (
        <button
          type="button"
          aria-label={gt`Reopen tab`}
          onClick={onReopen}
          className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:size-11"
        >
          <Undo2Icon className="size-4" aria-hidden />
        </button>
      ) : null}
    </div>
  );
}

function WorkspaceTabMenuItem({
  tab,
  onSelect,
}: {
  readonly tab: WorkspaceTab;
  readonly onSelect: (tab: WorkspaceTab) => void;
}) {
  const { title, terminal } = useWorkspaceTabTitle(tab);
  return (
    <MenuRadioItem value={tab.id} label={title} closeOnClick onClick={() => onSelect(tab)}>
      <span ref={terminal?.observeTitle} className="block truncate" dir={textDirection(title)}>
        {title}
      </span>
    </MenuRadioItem>
  );
}

export function CompactWorkspaceTabs({
  tabs,
  tab,
  triggerRef,
  canReopen,
  onSelect,
  onClose,
  tabActions,
  onReopen,
  launchItems,
}: {
  readonly tabs: readonly WorkspaceTab[];
  readonly tab: WorkspaceTab | undefined;
  readonly triggerRef: Ref<HTMLButtonElement>;
  readonly canReopen: boolean;
  readonly onSelect: (tab: WorkspaceTab) => void;
  readonly tabActions?: WorkspaceTabActions | undefined;
  readonly onClose: (tab: WorkspaceTab) => void;
  readonly onReopen: () => void;
  readonly launchItems: ReactNode;
}) {
  const gt = useGT();
  const titleId = useId();
  const m = useMessages();
  const { title } = useWorkspaceTabTitle(tab, true);
  return (
    <div className="workspace-tab-titlebar flex min-w-0 flex-1 items-center self-stretch">
      <Menu>
        <MenuTrigger
          render={
            <Button
              ref={triggerRef}
              type="button"
              variant="ghost"
              size="sm"
              aria-label={gt`Workspace tabs`}
              aria-describedby={titleId}
            />
          }
          data-tour="tabs"
          className="min-w-0 max-w-full"
        >
          <span id={titleId} className="flex min-w-0 gap-1">
            <span className="truncate" dir={textDirection(title)}>
              {title}
            </span>{" "}
            <span dir="auto">({tabs.length})</span>
          </span>
          <ChevronDownIcon aria-hidden />
        </MenuTrigger>
        <MenuPopup align="start">
          <MenuRadioGroup value={tab?.id ?? ""}>
            {tabs.map((candidate) => (
              <WorkspaceTabMenuItem key={candidate.id} tab={candidate} onSelect={onSelect} />
            ))}
          </MenuRadioGroup>
          {tabs.length > 0 ? <MenuSeparator /> : null}
          <MenuSub>
            <MenuSubTrigger>{gt`New tab`}</MenuSubTrigger>
            <MenuSubPopup>{launchItems}</MenuSubPopup>
          </MenuSub>
          {tabActions ? (
            WORKSPACE_TAB_COMMANDS.filter(tabActions.enabled).map((command) => (
              <MenuItem key={command} onClick={() => tabActions.run(command)}>
                {command === "workspace.muteTab" && tabActions.muted
                  ? gt`Unmute`
                  : m(workspaceTabMenuLabels[command])}
              </MenuItem>
            ))
          ) : tab ? (
            <MenuItem onClick={() => onClose(tab)}>{gt`Close ${{ title }}`}</MenuItem>
          ) : null}
          {canReopen ? <MenuItem onClick={onReopen}>{gt`Reopen tab`}</MenuItem> : null}
        </MenuPopup>
      </Menu>
      {tabActions?.renaming ? (
        <TabNameInput
          label={gt`Tab name`}
          name={title}
          className="w-32"
          onFinish={(name) => tabActions.finishRename(name === title ? null : name)}
        />
      ) : null}
      {tabActions?.muted ? (
        <BellOffIcon role="img" aria-label={gt`Muted`} className="size-3.5 shrink-0" />
      ) : null}
    </div>
  );
}
