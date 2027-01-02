import { Menu, MenuItem, MenuPopup } from "../ui/menu";
import { SampleOffer } from "../tour/SampleOffer";
import { useMemoryOffered } from "../../state/memory";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useSomeProjectHasRemote } from "../../state/entities";
import { WRAPPED_OFFERED } from "@t3tools/shared/wrappedEveryone";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  BookmarkIcon,
  CalendarClockIcon,
  ChartNoAxesColumnIcon,
  SettingsIcon,
  GiftIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { part, plural, T, useGT } from "gt-react";
import { mcpFailureRowId } from "@t3tools/client-runtime/tools-settings";
import { memo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useRouter } from "@tanstack/react-router";

import { useAtomValue } from "@effect/atom-react";
import { APP_BASE_NAME } from "../../branding";
import { useEnvironmentIdentificationMode } from "../../hooks/useSettings";
import { useHiddenNavigationEntries } from "../../hooks/useHiddenNavigationEntries";
import { isHomeDraftOpen } from "../../homeDraft";
import { shortcutLabelForCommand } from "../../keybindings";
import {
  navigateHistory,
  navigateToHistoryDestination,
  useNavigationDestinations,
  type HistoryDirection,
} from "../../navigationHistory";
import { mcpFailureNoticeAtom } from "../../state/presentation";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { useWrappedUnopened } from "../../state/wrappedNotice";
import { cn } from "../../lib/utils";
import { useIssuesSupported, usePullRequestsSupported } from "../../state/environments";
import {
  resolveEnvironmentIdentificationPillLabel,
  resolveSidebarStageBackdropVariant,
  SidebarStageBackdrop,
  useEnvironmentStageLabel,
} from "../SidebarStageBackdrop";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  SidebarFooter,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarTrigger,
  useSidebarMobile,
} from "../ui/sidebar";
import { readPullRequestListPreferences } from "../pullRequest/pullRequestListPreferences";
import { readIssueListPreferences } from "../issue/issueListPreferences";
import { IssueGlyph } from "../issue/issuePresentation";
import { isSidebarUtilityPage, useLeavePage, useNavigateToMainApp } from "./mainAppLocation";
import { SidebarThreadUndoNotice } from "./SidebarThreadUndoNotice";
import { SidebarHostPressureWarning } from "./SidebarHostPressureWarning";
import { SidebarProviderUpdatePill } from "./SidebarProviderUpdatePill";
import { SidebarUpdateArchitectureWarning, SidebarUpdatePill } from "./SidebarUpdatePill";
import { SidebarRunningWork } from "./SidebarRunningWork";
import { SidebarWaitingUpdate } from "./SidebarWaitingUpdate";
import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { observeResize } from "~/lib/observeResize";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export const SidebarChromeHeader = memo(function SidebarChromeHeader({
  isElectron,
}: {
  isElectron: boolean;
}) {
  const stageLabel = useEnvironmentStageLabel();
  const environmentIdentificationMode = useEnvironmentIdentificationMode();
  const gt = useGT();
  const backdropVariant = resolveSidebarStageBackdropVariant(
    stageLabel,
    environmentIdentificationMode,
  );
  const pillLabel =
    environmentIdentificationMode === "pill"
      ? resolveEnvironmentIdentificationPillLabel(stageLabel)
      : null;

  return (
    <div
      className={cn(
        "relative flex h-[var(--workspace-topbar-height)] shrink-0 flex-row items-center gap-2 pr-3",
        isElectron && "drag-region",
      )}
    >
      {backdropVariant ? <SidebarStageBackdrop variant={backdropVariant} /> : null}
      <div className="relative top-[calc(env(titlebar-area-y,0px)-env(safe-area-inset-top))] z-10 ml-[calc(var(--workspace-controls-left)-env(safe-area-inset-left))] flex shrink-0 items-center md:hidden">
        <SidebarTrigger
          variant={backdropVariant ? "media-navigation" : "ghost"}
          className="relative top-auto translate-y-0"
          aria-label={gt`Toggle main sidebar`}
        />
      </div>
      <div className="relative z-10 flex h-8 min-w-0 flex-1 flex-wrap content-start items-center gap-x-2 overflow-hidden py-0.5">
        <div className="flex shrink-0 items-center gap-1">
          <SidebarBrand onBackdrop={backdropVariant !== null} />
          {isElectron ? (
            <div className="hidden items-center md:flex">
              <HistoryNavigationButton direction="back" onBackdrop={backdropVariant !== null} />
              <HistoryNavigationButton direction="forward" onBackdrop={backdropVariant !== null} />
            </div>
          ) : null}
        </div>
        {pillLabel ? (
          <div className="ml-1 flex h-7 items-center">
            <Badge data-environment-identification="pill" size="sm" variant="secondary">
              {pillLabel}
            </Badge>
          </div>
        ) : null}
      </div>
    </div>
  );
});

export function SidebarBrandWidthProbe({
  isElectron,
  onWidthChange,
}: {
  isElectron: boolean;
  onWidthChange: (width: number) => void;
}) {
  const observeWidth = (probe: HTMLDivElement) => {
    return observeResize(probe, ([entry]) => {
      if (entry) onWidthChange(entry.borderBoxSize[0]?.inlineSize ?? probe.offsetWidth);
    });
  };

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none invisible fixed top-0 left-0 flex w-max border-r border-transparent pr-3"
      ref={observeWidth}
    >
      <div className="ml-[var(--workspace-titlebar-content-left)] flex gap-1">
        <SidebarBrandMark />
        {isElectron ? <div className="w-[calc(2*var(--workspace-titlebar-control-size))]" /> : null}
      </div>
    </div>
  );
}

function HistoryNavigationButton({
  direction,
  onBackdrop,
}: {
  direction: HistoryDirection;
  onBackdrop: boolean;
}) {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const gt = useGT();
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const longPress = useRef<number | undefined>(undefined);
  const longPressed = useRef(false);
  const destinations = useNavigationDestinations(direction, (path) => {
    if (path === "/issues") return gt`Issues`;
    if (path === "/pull-requests") return gt`Pull requests`;
    if (path === "/workflows") return gt`Workflows`;
    if (path === "/usage") return gt`Usage`;
    if (path === "/memory") return gt`Memory`;
    if (path === "/help") return gt`Help`;
    if (path === "/bots") return gt`Bots`;
    if (path === "/scheduled-tasks") return gt`Scheduled tasks`;
    if (path === "/linked") return gt`Linked chat`;
    if (path === "/draft") return gt`New chat`;
    if (path === "/wrapped") return gt`Wrapped`;
    return gt`Project`;
  });
  const shortcutLabel = shortcutLabelForCommand(
    keybindings,
    direction === "back" ? "navigation.back" : "navigation.forward",
  );
  const Icon = direction === "back" ? ArrowLeftIcon : ArrowRightIcon;
  const destination = destinations[0];
  if (!destination) return null;
  const title = destination.title;
  const label = direction === "back" ? gt`Back to: ${{ title }}` : gt`Forward to: ${{ title }}`;
  const cancelLongPress = () => window.clearTimeout(longPress.current);
  return (
    <Menu open={open} onOpenChange={setOpen}>
      <SharedTooltipTrigger
        render={
          <Button
            ref={anchor}
            aria-label={label}
            aria-haspopup="menu"
            aria-expanded={open}
            className={cn(
              "[-webkit-app-region:no-drag]",
              onBackdrop && "relative top-auto translate-y-0",
            )}
            onContextMenu={(event) => {
              event.preventDefault();
              cancelLongPress();
              setOpen(true);
            }}
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              longPressed.current = false;
              longPress.current = window.setTimeout(() => {
                longPressed.current = true;
                setOpen(true);
              }, 500);
            }}
            onPointerUp={cancelLongPress}
            onPointerLeave={cancelLongPress}
            onPointerCancel={cancelLongPress}
            onClick={(event) => {
              if (event.detail === 0 || !longPressed.current) navigateHistory(direction);
              longPressed.current = false;
            }}
            onKeyDown={(event) => {
              if (
                event.key !== "ArrowDown" &&
                event.key !== "ContextMenu" &&
                !(event.shiftKey && event.key === "F10")
              )
                return;
              event.preventDefault();
              setOpen(true);
            }}
            size="icon-sm"
            variant={onBackdrop ? "media-navigation" : "ghost"}
          />
        }
        label={shortcutLabel ? `${label} (${shortcutLabel})` : label}
        side="bottom"
      >
        <Icon className="size-3.5" />
      </SharedTooltipTrigger>
      <MenuPopup anchor={anchor} align="start" className="max-w-72" finalFocus={anchor}>
        {destinations.map((item) => (
          <MenuItem key={item.key} onClick={() => navigateToHistoryDestination(item.key)}>
            <span className="truncate">{item.title}</span>
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

function SidebarBrand({ onBackdrop }: { onBackdrop: boolean }) {
  const router = useRouter();
  return (
    <Link
      // oxlint-disable-next-line t3code/no-untranslated-copy -- product name
      aria-label="Fox home"
      className={cn(
        "relative z-10 ml-[var(--workspace-titlebar-content-left)] hidden h-7 w-fit min-w-0 shrink-0 items-center overflow-hidden rounded-md outline-hidden ring-ring focus-visible:ring-2 focus-visible:ring-inset md:flex",
        onBackdrop ? "text-white" : "text-foreground",
      )}
      onClick={(event) => {
        // Modified clicks open another tab or window.
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        // Home would replace itself with this same draft, leaving a duplicate Back stop.
        if (isHomeDraftOpen(router)) event.preventDefault();
      }}
      to="/"
    >
      <SidebarBrandMark />
    </Link>
  );
}

function SidebarBrandMark() {
  return <span className="truncate text-sm font-medium tracking-tight">{APP_BASE_NAME}</span>;
}

function SidebarUtilityItem({
  icon,
  label,
  terminalLabel = label,
  attention = false,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  terminalLabel?: string;
  attention?: boolean;
  onClick: () => void;
}) {
  return (
    // Shrinks only when the footer row runs out of room.
    <SidebarMenuItem className="min-w-0 *:max-w-full app-terminal-look:shrink-0">
      <SharedTooltipTrigger
        render={
          <SidebarMenuButton
            aria-label={label}
            onClick={onClick}
            size="icon"
            data-look-text-control=""
          >
            <span className="contents app-terminal-look:hidden">{icon}</span>
            <span aria-hidden className="hidden app-terminal-look:inline">
              {terminalLabel}
            </span>
            {attention ? (
              <span
                aria-hidden
                className="absolute right-1 top-1 size-2 rounded-full bg-warning ring-2 ring-sidebar"
              />
            ) : null}
          </SidebarMenuButton>
        }
        label={label}
      />
    </SidebarMenuItem>
  );
}

const SidebarUtilityMenu = memo(function SidebarUtilityMenu() {
  const navigate = useNavigate();
  const navigateToMainApp = useNavigateToMainApp();
  const leavePage = useLeavePage();
  const gt = useGT();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const utilityPage = useLocation({
    select: ({ pathname }) => (isSidebarUtilityPage(pathname) ? pathname : null),
  });
  const { count, first } = useAtomValue(mcpFailureNoticeAtom);
  const settingsLabel = gt`Settings`;
  const settingsNoticeLabel =
    count === 0
      ? settingsLabel
      : gt`${plural(
          { count },
          {
            one: part`Settings, ${{ count }} tool server failed`,
            other: part`Settings, ${{ count }} tool servers failed`,
          },
        )}`;
  const isWrappedUnopened = useWrappedUnopened();
  const memoryOffered = useMemoryOffered(usePrimaryEnvironmentId());
  const hasRemote = useSomeProjectHasRemote();
  const pullRequestsSupported = usePullRequestsSupported() && hasRemote;
  const issuesSupported = useIssuesSupported() && hasRemote;
  const [hiddenEntries] = useHiddenNavigationEntries();
  const showsPullRequests = pullRequestsSupported && !hiddenEntries.includes("pullRequests");
  const showsIssues = issuesSupported && !hiddenEntries.includes("issues");
  // A page whose entry stands in this row is left by that entry; the others need a way back.
  const needsBack =
    utilityPage !== null &&
    !(showsPullRequests && utilityPage.startsWith("/pull-requests")) &&
    !(showsIssues && utilityPage.startsWith("/issues"));
  const closeMobileSidebar = () => {
    if (isMobile) {
      setOpenMobile(false);
    }
  };
  const handlePullRequestsClick = () => {
    closeMobileSidebar();
    if (leavePage("/pull-requests")) return;
    void navigate({
      to: "/pull-requests",
      search: readPullRequestListPreferences(),
    });
  };
  const handleIssuesClick = () => {
    closeMobileSidebar();
    if (leavePage("/issues")) return;
    void navigate({ to: "/issues", search: readIssueListPreferences() });
  };
  const handleSettingsClick = () => {
    closeMobileSidebar();
    if (leavePage("/settings")) return;
    if (first) {
      void navigate({
        to: "/settings/tools",
        search: { machine: first.environmentId, project: undefined, checkout: undefined },
        hash: mcpFailureRowId(first.failure),
        hashScrollIntoView: false,
      });
    } else {
      void navigate({ to: "/settings" });
    }
  };

  const togglePage = (to: "/scheduled-tasks" | "/memory" | "/usage") => {
    closeMobileSidebar();
    if (!leavePage(to)) void navigate({ to });
  };

  const handleWrappedClick = () => {
    closeMobileSidebar();
    void navigate({ to: "/wrapped" });
  };

  const handleBackClick = () => {
    closeMobileSidebar();
    void navigateToMainApp();
  };

  return (
    // Keep room for undo and updates at the minimum sidebar width.
    <SidebarMenu className="flex-row items-center app-terminal-look:flex-wrap @max-[14.5rem]:has-[[data-host-pressure]]:[&_[data-size=icon]]:max-w-6">
      {needsBack ? (
        <SidebarMenuItem className="min-w-0 flex-1">
          <SidebarMenuButton onClick={handleBackClick}>
            <ArrowLeftIcon />
            <span>
              <T>Back</T>
            </span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      ) : (
        <>
          <SidebarUtilityItem
            icon={<SettingsIcon />}
            attention={count > 0}
            label={settingsNoticeLabel}
            terminalLabel={settingsLabel}
            onClick={handleSettingsClick}
          />
          <SidebarUtilityItem
            icon={<CalendarClockIcon />}
            label={gt`Scheduled tasks`}
            onClick={() => togglePage("/scheduled-tasks")}
          />
          {memoryOffered ? (
            <SidebarUtilityItem
              icon={<BookmarkIcon />}
              label={gt`Memory`}
              onClick={() => togglePage("/memory")}
            />
          ) : null}
          {showsPullRequests ? (
            <SidebarUtilityItem
              icon={<PullRequestGlyph.pullRequest />}
              label={gt`Pull requests`}
              terminalLabel={gt`PRs`}
              onClick={handlePullRequestsClick}
            />
          ) : null}
          {showsIssues ? (
            <SidebarUtilityItem
              icon={<IssueGlyph.issue />}
              label={gt({ context: "sidebar link to the list of issues" })`Issues`}
              onClick={handleIssuesClick}
            />
          ) : null}
          {!hiddenEntries.includes("usage") ? (
            <SidebarUtilityItem
              icon={<ChartNoAxesColumnIcon />}
              label={gt`Usage`}
              onClick={() => togglePage("/usage")}
            />
          ) : null}
          {WRAPPED_OFFERED ? (
            <SidebarUtilityItem
              icon={
                <>
                  <GiftIcon />
                  {isWrappedUnopened ? (
                    <span
                      aria-hidden
                      className="absolute right-1 top-1 size-2 rounded-full bg-primary ring-2 ring-sidebar"
                    />
                  ) : null}
                </>
              }
              label={gt`Wrapped 2026`}
              onClick={handleWrappedClick}
            />
          ) : null}
        </>
      )}
      <SidebarThreadUndoNotice />
      <SidebarHostPressureWarning />
      <SidebarUpdatePill />
    </SidebarMenu>
  );
});

export const SidebarChromeFooter = memo(function SidebarChromeFooter({
  isElectron,
}: {
  isElectron: boolean;
}) {
  return (
    <SidebarFooter className="@container">
      {/* Half the footer's gap: the icon buttons below already have space above their icons. */}
      <div className="-mb-1 flex flex-col gap-2 empty:hidden">
        <SidebarProviderUpdatePill />
        <SidebarUpdateArchitectureWarning />
        <SidebarWaitingUpdate />
        <SampleOffer />
      </div>
      <SidebarRunningWork />
      <div className={cn(isElectron && "drag-region")}>
        <SidebarUtilityMenu />
      </div>
    </SidebarFooter>
  );
});
