import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { TerminalProgramStatus } from "@t3tools/contracts/terminal";
import { useGT, useMessages } from "gt-react";
import { ChevronDownIcon, CircleAlertIcon, PinIcon } from "lucide-react";
import { useState, type MouseEvent, type ReactNode } from "react";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { cn } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import { useAttentionItem } from "../../state/attention";
import { attentionReasonLabel } from "../../state/attention.logic";
import { useEnvironmentScope } from "../../state/session";
import type { ThreadTerminalGroup } from "../../types";
import { TabNameInput } from "../TabNameInput";
import { Button } from "../ui/button";
import { PanelTabCloseButton } from "../ui/panel-tab-close-button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { TerminalProgramIcon } from "./TerminalProgramIcon";
import {
  endTerminalRename,
  startTerminalRename,
  terminalRenameKey,
  useTerminalRenameStore,
} from "./terminalRenameStore";

/** What the names of one drawer's or panel's terminals need, in the list and above each pane. */
export interface TerminalNames {
  readonly threadRef: ScopedThreadRef;
  readonly activeTerminalId: string;
  readonly labelById: ReadonlyMap<string, string>;
  readonly programsById: ReadonlyMap<string, TerminalProgramStatus> | undefined;
  readonly closeShortcutLabel: string | undefined;
  readonly onActivate: (terminalId: string) => void;
  readonly onClose: (terminalId: string) => void;
  readonly onRename: ((terminalId: string, name: string) => void) | undefined;
}

/** A terminal's close button and name. Drag the name to move the terminal. */
export function TerminalName({
  names,
  terminalId,
  renamesHere,
  detail,
  className,
  children,
}: {
  readonly names: TerminalNames;
  readonly terminalId: string;
  /** One of the places that show a terminal has the field while it is renamed. */
  readonly renamesHere: boolean;
  readonly detail?: string | undefined;
  readonly className?: string;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  const { threadRef, onRename } = names;
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthTerminalOperateScope);
  const renaming =
    useTerminalRenameStore((state) => state.key) === terminalRenameKey(threadRef, terminalId);
  const isActive = terminalId === names.activeTerminalId;
  const label = names.labelById.get(terminalId) ?? gt`Terminal`;
  const program = names.programsById?.get(terminalId);
  const closeLabel =
    isActive && names.closeShortcutLabel
      ? gt`Close ${{ terminal: label }} (${{ shortcut: names.closeShortcutLabel }})`
      : gt`Close ${{ terminal: label }}`;
  const openMenu = async (event: MouseEvent) => {
    const api = readLocalApi();
    if (!api || !onRename) return;
    event.preventDefault();
    const action = await api.contextMenu.show(
      [
        { id: "rename", label: gt`Rename` },
        { id: "close", label: gt`Close` },
      ],
      { x: event.clientX, y: event.clientY },
      contextMenuSourceOf(event),
    );
    if (action === "rename") startTerminalRename(threadRef, terminalId);
    if (action === "close") names.onClose(terminalId);
  };
  return (
    <div
      onContextMenu={(event) => void openMenu(event)}
      className={cn("group/tab flex min-w-0 items-center gap-1 text-xs", className)}
    >
      {canOperate ? (
        <PanelTabCloseButton
          label={closeLabel}
          onClick={() => names.onClose(terminalId)}
          tooltip={closeLabel}
        >
          <TerminalProgramIcon status={program} />
        </PanelTabCloseButton>
      ) : (
        <TerminalProgramIcon status={program} />
      )}
      {renaming && renamesHere ? (
        <TabNameInput
          label={gt`Terminal name`}
          name={label}
          className="mr-1 min-w-0 flex-1"
          onFinish={(name) => {
            endTerminalRename();
            if (name !== label) onRename?.(terminalId, name);
          }}
        />
      ) : (
        <div
          data-terminal-drag-name={terminalId}
          className="flex min-w-0 flex-1 items-center gap-1.5 self-stretch"
        >
          <button
            type="button"
            aria-pressed={isActive}
            className="flex min-w-0 cursor-pointer items-center gap-1 self-stretch rounded-sm text-start focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring only:flex-1"
            onClick={() => names.onActivate(terminalId)}
            onDoubleClick={() => {
              if (canOperate && onRename) startTerminalRename(threadRef, terminalId);
            }}
          >
            <TerminalAttentionMark threadRef={threadRef} terminalId={terminalId} />
            <span className="min-w-0 truncate">{label}</span>
            {program?.state === "working" && program.progress !== null ? (
              <span
                aria-hidden
                className="text-3xs text-muted-foreground tabular-nums group-data-active-terminal/pane:text-sidebar-muted-foreground"
              >
                {program.progress}%
              </span>
            ) : null}
          </button>
          {detail !== undefined && detail !== label ? (
            <span
              dir="auto"
              className="min-w-0 flex-1 truncate text-muted-foreground group-data-active-terminal/pane:text-sidebar-muted-foreground"
            >
              {detail}
            </span>
          ) : null}
        </div>
      )}
      {children}
    </div>
  );
}

function TerminalAttentionMark({
  threadRef,
  terminalId,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly terminalId: string;
}) {
  const item = useAttentionItem(threadRef, terminalId);
  const m = useMessages();
  if (!item) return null;
  const label = attentionReasonLabel(item.reason, item.name, m);
  return (
    <SharedTooltipTrigger label={label} render={<span />}>
      <CircleAlertIcon aria-hidden className="size-3.5 text-warning-foreground" />
      <span className="sr-only">{label}</span>
    </SharedTooltipTrigger>
  );
}

export interface TerminalListPin {
  readonly pinned: boolean;
  readonly onChange: (pinned: boolean) => void;
}

/** Every terminal of a drawer or panel, by tab. `shownIds` have their name above their pane. */
export function TerminalList({
  names,
  groups,
  shownIds,
  pin,
}: {
  readonly names: TerminalNames;
  readonly groups: readonly ThreadTerminalGroup[];
  readonly shownIds: readonly string[];
  /** Left out where the window has no room for a list that stays. */
  readonly pin: TerminalListPin | undefined;
}) {
  const gt = useGT();
  return (
    <div className="flex min-h-0 flex-col">
      {pin ? (
        <div className="flex h-7 shrink-0 items-center justify-between ps-2 text-2xs text-muted-foreground">
          {gt`Terminals`}
          <button
            type="button"
            aria-label={gt`Pin the terminal list`}
            aria-pressed={pin.pinned}
            onClick={() => pin.onChange(!pin.pinned)}
            className="grid size-6 place-items-center rounded-sm hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring aria-pressed:text-foreground"
          >
            <PinIcon aria-hidden className={cn("size-3", pin.pinned && "fill-current")} />
          </button>
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {groups.map((group, index) => (
          <div
            key={group.id}
            role="group"
            className={cn("flex flex-col gap-0.5", index > 0 && "mt-1 border-t border-border pt-1")}
          >
            {group.terminalIds.map((terminalId) => (
              <TerminalName
                key={terminalId}
                names={names}
                terminalId={terminalId}
                renamesHere={!shownIds.includes(terminalId)}
                className={cn(
                  "h-7 rounded-md px-1.5",
                  terminalId === names.activeTerminalId
                    ? "bg-sidebar-row-active font-medium text-sidebar-foreground forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2"
                    : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                )}
              />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

/** "3 terminals": opens the list, or closes the pinned one. */
export function TerminalListButton({
  drawerId,
  count,
  open,
  onOpenChange,
  pinnedList,
  children,
}: {
  readonly drawerId: string;
  readonly count: number;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly pinnedList: boolean;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const label = gt`${{ count }} terminals`;
  const [trigger, setTrigger] = useState<HTMLElement | null>(null);
  return (
    <Popover open={open && !pinnedList} onOpenChange={(next) => onOpenChange(next)}>
      <PopoverTrigger
        ref={setTrigger}
        aria-label={label}
        render={<Button variant="ghost-muted" size="xs" aria-expanded={open || pinnedList} />}
      >
        <span className="@max-[17rem]:hidden">{label}</span>
        <span className="hidden @max-[17rem]:inline">{count}</span>
        <ChevronDownIcon aria-hidden />
      </PopoverTrigger>
      <PopoverPopup
        align="end"
        padding="none"
        width="sm"
        aria-label={gt`Terminals`}
        data-terminal-drawer-part={drawerId}
        // Choosing a terminal has already put the keyboard in it.
        finalFocus={() =>
          trigger?.ownerDocument.activeElement?.closest("[data-pane]") ? false : trigger
        }
      >
        <div className="p-1">{children}</div>
      </PopoverPopup>
    </Popover>
  );
}
