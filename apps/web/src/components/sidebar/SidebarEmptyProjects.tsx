import { groupIconFallbacks } from "@t3tools/client-runtime/state/project-grouping";
import type { ContextMenuSource } from "@t3tools/contracts/ipc";
import { EllipsisIcon, PlusIcon } from "lucide-react";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { textDirection } from "~/textDirection";
import { contextMenuSourceOf } from "../../contextMenuSource";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { sidebarFolderRowId } from "./SidebarProjectFolderHeader";

const PREVIEW_COUNT = 5;
const SECTION_ROW = "projects";
const ROW_CLASS_NAME =
  "flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-(--control-radius) px-(--sidebar-row-content-inset) text-left text-sm outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

type OpenMenu = (
  group: SidebarProjectSnapshot,
  position: { x: number; y: number },
  source: ContextMenuSource,
) => void;

/** The projects that have no chat in the list. */
export function SidebarEmptyProjects(props: {
  readonly groups: readonly SidebarProjectSnapshot[];
  /** Lists every project, for a search. */
  readonly all?: boolean;
  readonly expanded: boolean;
  readonly onToggle: (() => void) | undefined;
  readonly onOpen: (group: SidebarProjectSnapshot) => void;
  readonly onContextMenu: OpenMenu;
}) {
  const gt = useGT();
  const [showAll, setShowAll] = useState(false);
  const { groups, expanded } = props;
  if (groups.length === 0) return null;
  const shown = props.all || showAll ? groups : groups.slice(0, PREVIEW_COUNT);
  return (
    <>
      <li
        data-thread-selection-safe
        data-testid="sidebar-empty-projects"
        className="relative mx-0.5 flex h-8 list-none items-center"
      >
        <CollapsibleSectionHeader
          data-sidebar-row={SECTION_ROW}
          onClick={props.onToggle}
          expanded={props.onToggle ? expanded : undefined}
          accessory={<span className="font-normal tabular-nums">{groups.length}</span>}
        >
          {gt({ context: "sidebar section: projects without chats" })`Projects`}
        </CollapsibleSectionHeader>
      </li>
      {expanded
        ? shown.map((group) => (
            <EmptyProjectRow
              key={group.projectKey}
              group={group}
              onOpen={props.onOpen}
              onContextMenu={props.onContextMenu}
            />
          ))
        : null}
      {expanded && !props.all && groups.length > PREVIEW_COUNT ? (
        <li className="list-none px-2">
          <Button
            variant="ghost-muted"
            size="sm"
            data-sidebar-row={`${SECTION_ROW}:more`}
            data-sidebar-parent={SECTION_ROW}
            onClick={() => setShowAll((value) => !value)}
          >
            {showAll ? gt`Show less` : gt`Show all`}
          </Button>
        </li>
      ) : null}
    </>
  );
}

function EmptyProjectRow({
  group,
  onOpen,
  onContextMenu,
}: {
  readonly group: SidebarProjectSnapshot;
  readonly onOpen: (group: SidebarProjectSnapshot) => void;
  readonly onContextMenu: OpenMenu;
}) {
  const gt = useGT();
  const rowId = sidebarFolderRowId(group.projectKey);
  return (
    <li data-testid="sidebar-empty-project" className="group/empty-project relative list-none">
      <button
        type="button"
        data-sidebar-row={rowId}
        data-sidebar-parent={SECTION_ROW}
        aria-label={gt`New chat in ${{ project: group.displayName }}`}
        className={`${ROW_CLASS_NAME} pe-8 text-sidebar-foreground`}
        onClick={() => onOpen(group)}
        onContextMenu={(event) => {
          event.preventDefault();
          onContextMenu(group, { x: event.clientX, y: event.clientY }, contextMenuSourceOf(event));
        }}
      >
        <span className="contents app-terminal-look:hidden">
          <ProjectFavicon
            project={group}
            fallbackProjects={groupIconFallbacks(group.memberProjects, group)}
            className="pointer-events-none size-4 shrink-0"
          />
        </span>
        <span className="min-w-0 flex-1 truncate" dir={textDirection(group.displayName)}>
          {group.displayName}
        </span>
      </button>
      <span className="absolute inset-y-0 right-1 flex items-center opacity-0 focus-within:opacity-100 group-hover/empty-project:opacity-100 pointer-coarse:opacity-100">
        <SharedTooltipTrigger
          render={
            <Button
              data-sidebar-action-for={rowId}
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Project actions`}
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                onContextMenu(
                  group,
                  { x: rect.left, y: rect.bottom },
                  event.detail === 0 ? "keyboard" : "mouse",
                );
              }}
            />
          }
          label={gt`Project actions`}
        >
          <EllipsisIcon aria-hidden />
        </SharedTooltipTrigger>
      </span>
    </li>
  );
}

/** Under the name of a project that lists no chat. */
export function SidebarNewChatRow({
  group,
  onOpen,
}: {
  readonly group: SidebarProjectSnapshot;
  readonly onOpen: (group: SidebarProjectSnapshot) => void;
}) {
  const parent = sidebarFolderRowId(group.projectKey);
  return (
    <li className="list-none">
      <button
        type="button"
        data-sidebar-row={`${parent}:new-chat`}
        data-sidebar-parent={parent}
        className={`${ROW_CLASS_NAME} text-sidebar-muted-foreground hover:text-sidebar-foreground`}
        onClick={() => onOpen(group)}
      >
        <PlusIcon aria-hidden className="size-4 shrink-0" />
        <T>New chat</T>
      </button>
    </li>
  );
}
