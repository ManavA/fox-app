import { useGT } from "gt-react";
import { FolderPlusIcon, SearchIcon, SquarePenIcon, XIcon } from "lucide-react";
import {
  type ComponentProps,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { useStore } from "zustand";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { SidebarInput, SidebarMenuButton } from "../ui/sidebar";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { textDirection } from "~/textDirection";
import {
  activeSearchResultIndex,
  searchResultElementId,
  type SearchHighlight,
} from "./SidebarSearchResults";

export interface SidebarThreadHeaderProps {
  hasProjects: boolean;
  viewMenu: ReactNode;
  projectScope: ReactNode;
  onNewThread: (event: ReactMouseEvent) => void;
  onNewProject?: (() => void) | undefined;
  newThreadDisabled: boolean;
  newThreadShortcutLabel: string | null | undefined;
  newThreadInProjectShortcutLabel: string | null | undefined;
  showNewThreadInProjectHint: boolean;
  searchInputRef: RefObject<HTMLInputElement | null>;
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  onSearchFocus: () => void;
  onSearchKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
  isSearching: boolean;
  searchResultKeys: ReadonlyArray<string>;
  highlightsFirstResult: boolean;
  searchHighlight: SearchHighlight;
  onClearSearch: () => void;
}

export function SidebarThreadHeader({
  hasProjects,
  viewMenu,
  projectScope,
  onNewThread,
  onNewProject,
  newThreadDisabled,
  newThreadShortcutLabel,
  newThreadInProjectShortcutLabel,
  showNewThreadInProjectHint,
  searchInputRef,
  searchQuery,
  onSearchQueryChange,
  onSearchFocus,
  onSearchKeyDown,
  isSearching,
  searchResultKeys,
  highlightsFirstResult,
  searchHighlight,
  onClearSearch,
}: SidebarThreadHeaderProps) {
  const gt = useGT();
  const newThreadLabel = newThreadShortcutLabel
    ? gt`New chat (${{ shortcut: newThreadShortcutLabel }})`
    : gt`New chat`;

  return (
    <div data-sidebar-thread-header="" className="flex flex-col gap-1">
      <div data-calm="" className="isolate flex items-center gap-1">
        <div
          data-tour="search"
          className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-sm font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-within:bg-sidebar-row-hover focus-within:text-sidebar-foreground focus-within:ring-1 focus-within:ring-inset focus-within:ring-ring/70"
        >
          <SearchIcon className="size-4 shrink-0 text-(--sidebar-icon-color)" />
          <SidebarSearchInput
            inputRef={searchInputRef}
            query={searchQuery}
            onQueryChange={onSearchQueryChange}
            onFocus={onSearchFocus}
            onKeyDown={onSearchKeyDown}
            isSearching={isSearching}
            resultKeys={searchResultKeys}
            highlightsFirst={highlightsFirstResult}
            highlight={searchHighlight}
          />
          {isSearching ? (
            <Button
              type="button"
              size="icon-micro"
              variant="ghost-muted"
              className="shrink-0"
              aria-label={gt`Clear chat search`}
              onClick={() => {
                onClearSearch();
                searchInputRef.current?.focus();
              }}
            >
              <XIcon className="size-3" />
            </Button>
          ) : null}
        </div>
        {hasProjects ? (
          <>
            <div data-calm-reveal="" className="flex shrink-0 items-center">
              {projectScope}
            </div>
            {viewMenu}
          </>
        ) : null}
      </div>
      <div className="flex flex-col gap-0.5">
        <SharedTooltipTrigger
          label={
            showNewThreadInProjectHint ? (
              <span className="flex flex-col gap-0.5">
                <span>{newThreadLabel}</span>
                <span className="text-muted-foreground">
                  {newThreadInProjectShortcutLabel
                    ? gt`New chat in current project: Shift+click (${{ shortcut: newThreadInProjectShortcutLabel }})`
                    : gt`New chat in current project: Shift+click`}
                </span>
              </span>
            ) : (
              newThreadLabel
            )
          }
          render={
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-look-list-action=""
              className="w-full justify-start pointer-coarse:h-11"
              disabled={newThreadDisabled}
              onClick={onNewThread}
            />
          }
        >
          <SquarePenIcon className="size-4" />
          <span className="truncate">{gt`New chat`}</span>
          {newThreadShortcutLabel ? (
            <kbd aria-hidden className="ms-auto hidden app-terminal-look:inline">
              {newThreadShortcutLabel}
            </kbd>
          ) : null}
        </SharedTooltipTrigger>
        {onNewProject ? (
          <SharedTooltipTrigger
            label={gt`Add project`}
            render={
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-look-list-action=""
                className="w-full justify-start pointer-coarse:h-11"
                onClick={onNewProject}
              />
            }
          >
            <FolderPlusIcon className="size-4" />
            <span className="truncate">{gt`Add project`}</span>
            <kbd aria-hidden className="ms-auto hidden app-terminal-look:inline">
              ↵
            </kbd>
          </SharedTooltipTrigger>
        ) : null}
      </div>
    </div>
  );
}

/** The part of the header that follows the highlighted result. */
function SidebarSearchInput({
  inputRef,
  ...props
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  query: string;
  onQueryChange: (value: string) => void;
  onFocus: () => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
  isSearching: boolean;
  resultKeys: ReadonlyArray<string>;
  highlightsFirst: boolean;
  highlight: SearchHighlight;
}) {
  const gt = useGT();
  const activeIndex = useStore(props.highlight, ({ key }) =>
    activeSearchResultIndex(props.resultKeys, key, !props.highlightsFirst),
  );
  const resultsVisible = props.resultKeys.length > 0;
  return (
    <SidebarInput
      ref={inputRef}
      nativeInput
      type="search"
      dir={textDirection(props.query) ?? "auto"}
      value={props.query}
      onChange={(event) => props.onQueryChange(event.currentTarget.value)}
      onFocus={props.onFocus}
      onKeyDown={props.onKeyDown}
      placeholder={gt({ context: "search field placeholder" })`Search`}
      aria-label={gt`Search chats`}
      role="combobox"
      aria-autocomplete="list"
      aria-expanded={resultsVisible}
      aria-controls={
        !resultsVisible
          ? undefined
          : props.isSearching
            ? "sidebar-thread-search-results sidebar-more-search-results"
            : "sidebar-thread-search-results"
      }
      aria-activedescendant={
        resultsVisible && activeIndex >= 0 ? searchResultElementId(activeIndex) : undefined
      }
      className="min-w-0 flex-1"
    />
  );
}

export function SidebarHeaderIconButton({
  label,
  tooltip = label,
  className,
  children,
  ...rest
}: {
  label: string;
  tooltip?: ReactNode;
  className?: string | undefined;
  children?: ReactNode;
} & Omit<
  ComponentProps<typeof SidebarMenuButton>,
  "children" | "className" | "tooltip" | "isActive" | "aria-label"
>) {
  return (
    <SharedTooltipTrigger
      render={
        <SidebarMenuButton
          size="icon"
          type="button"
          aria-label={label}
          {...rest}
          className={cn("relative size-7 shrink-0 not-pointer-fine:overflow-visible", className)}
        />
      }
      label={tooltip}
    >
      {children}
      <span
        aria-hidden
        className="absolute left-1/2 top-1/2 -z-10 size-[max(100%,3rem)] -translate-1/2 pointer-fine:hidden"
      />
    </SharedTooltipTrigger>
  );
}
