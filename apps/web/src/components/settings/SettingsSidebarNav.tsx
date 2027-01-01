import {
  lazy,
  Suspense,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ComponentType,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import {
  ChevronRightIcon,
  CircleAlertIcon,
  ArchiveIcon,
  FlaskConicalIcon,
  BotIcon,
  PlugIcon,
  createLucideIcon,
  CalendarClockIcon,
  FolderTreeIcon,
  GitBranchIcon,
  GlobeIcon,
  GraduationCapIcon,
  CpuIcon,
  ListChecksIcon,
  InfoIcon,
  MessageSquareTextIcon,
  MessagesSquareIcon,
  PanelsTopLeftIcon,
  KeyboardIcon,
  KeyRoundIcon,
  MicIcon,
  PaletteIcon,
  SearchIcon,
  ServerIcon,
  Settings2Icon,
  ShieldCheckIcon,
  MousePointerClickIcon,
  WrenchIcon,
  XIcon,
  CircleHelpIcon,
} from "lucide-react";
import { resolveEventKeys } from "@t3tools/shared/keybindings";
import { isProviderSnapshotPickerReady } from "@t3tools/client-runtime/state/provider-instance-display";
import { EXAMPLE_AGENT_INSTANCE_ID } from "@t3tools/contracts/sampleProject";
import { useLocation, useNavigate } from "@tanstack/react-router";

import { useOpenHelp } from "../help/useHelpItems";
import { useAtomValue } from "@effect/atom-react";
import { mSource, T, useGT, useMessages, part, plural } from "gt-react";

import { mcpFailuresByEnvironmentAtom } from "../../state/presentation";
import {
  useEnvironmentProvidersIgnoringCheckedAt,
  useEnvironments,
} from "../../state/environments";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { cn } from "../../lib/utils";
import { getDefaultProviderInstanceModel } from "../../providerInstances";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { PickerRowContent } from "../ui/picker-row-content";
import {
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarInput,
} from "../ui/sidebar";
import { scrollToSettingsTarget } from "./settingsLayout";
import { useSettingsSectionPrefetch } from "./useSettingsSectionPrefetch";
import {
  searchSettings,
  revealSettingsSearchTarget,
  settingsNavGroups,
  SETTINGS_NAV_LABELS,
  SETTINGS_SECTION_LABELS,
  type SettingsPath,
  type SettingsSearchItem,
} from "./settingsSearch";
import {
  useAvailableSettingsSearchItems,
  useHasSecretProvidersEnvironment,
} from "./useAvailableSettingsSearchItems";
import { handleSettingsSectionKeyDown } from "./settingsSectionNavigation";
import { openCommandPalette } from "../../commandPaletteBus";
import { workspaceAreaProps } from "../../lib/workspaceFocus";

const SnapShotIcon = createLucideIcon("snap-shot", [
  [
    "path",
    {
      d: "M8 3H6a3 3 0 0 0-3 3v2M16 3h2a3 3 0 0 1 3 3v2M21 16v2a3 3 0 0 1-3 3h-2M8 21H6a3 3 0 0 1-3-3v-2",
      key: "capture-frame",
    },
  ],
  ["rect", { width: "10", height: "8", x: "7", y: "8", rx: "2", key: "window" }],
  ["circle", { cx: "12", cy: "12", r: "1.5", key: "lens" }],
]);

const T3ConnectSidebarSignIn = lazy(() =>
  import("../clerk/T3ConnectSidebarSignIn").then((module) => ({
    default: module.T3ConnectSidebarSignIn,
  })),
);
const T3ConnectSidebarAvatar = lazy(() =>
  import("../clerk/T3ConnectSidebarSignIn").then((module) => ({
    default: module.T3ConnectSidebarAvatar,
  })),
);

const SETTINGS_SECTION_ICONS: Readonly<
  Record<SettingsPath, ComponentType<{ className?: string }>>
> = {
  "/settings/general": Settings2Icon,
  "/settings/diagnostics": WrenchIcon,
  "/settings/voice": MicIcon,
  "/settings/appearance": PaletteIcon,
  "/settings/chat": MessageSquareTextIcon,
  "/settings/projects": PanelsTopLeftIcon,
  "/settings/keybindings": KeyboardIcon,
  "/settings/snap-shot": SnapShotIcon,
  "/settings/providers": BotIcon,
  "/settings/tools": PlugIcon,
  "/settings/learning": GraduationCapIcon,
  "/settings/local-models": CpuIcon,
  "/settings/decision-engine": ListChecksIcon,
  "/settings/threads": MessagesSquareIcon,
  "/settings/browser": GlobeIcon,
  "/settings/computer-control": MousePointerClickIcon,
  "/settings/scheduled-tasks": CalendarClockIcon,
  "/settings/source-control": GitBranchIcon,
  "/settings/worktrees": FolderTreeIcon,
  "/settings/connections": ServerIcon,
  "/settings/access": ShieldCheckIcon,
  "/settings/secrets": KeyRoundIcon,
  "/settings/maintenance": WrenchIcon,
  "/settings/labs": FlaskConicalIcon,
  "/settings/about": InfoIcon,
  "/settings/archived": ArchiveIcon,
};

// Detail pages without a nav entry highlight the page that links to them.
const SETTINGS_DETAIL_PAGE_PARENTS: Readonly<Record<string, SettingsPath>> = {
  "/settings/diagnostics": "/settings/maintenance",
  "/settings/open-source-licenses": "/settings/about",
};

function scrollIntoNearestView(element: HTMLElement | null) {
  element?.scrollIntoView({ block: "nearest" });
}

function SettingsSectionIcon({ to }: { to: SettingsPath }) {
  const Icon = SETTINGS_SECTION_ICONS[to];
  return <Icon className="size-4 shrink-0 text-(--sidebar-icon-color)" />;
}

/** Beside the page in a wide window. In a narrow one it is the first screen, and a page covers it. */
export function SettingsSidebarNav({
  pathname,
  listOpen,
  onListOpenChange,
  closeButton,
}: {
  pathname: string;
  listOpen: boolean;
  onListOpenChange: (open: boolean) => void;
  /** Closes the window from the list; the page has its own. */
  closeButton?: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const navArea = workspaceAreaProps("settings-nav", 0, gt`Settings sections`);
  const navigate = useNavigate();
  const openHelp = useOpenHelp();
  const preloadSection = useSettingsSectionPrefetch();
  const currentHash = useLocation({ select: (location) => location.hash });
  const activePath = SETTINGS_DETAIL_PAGE_PARENTS[pathname] ?? pathname;
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const isNarrow = useMediaQuery("(width < 48rem)");
  const [activeResultIndex, setActiveResultIndex] = useState(0);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [scrollActiveResult, setScrollActiveResult] = useState(true);
  const mcpIssues = useAtomValue(mcpFailuresByEnvironmentAtom);
  const { environments } = useEnvironments();
  const providersByEnvironment = useEnvironmentProvidersIgnoringCheckedAt();
  const connectedEnvironments = environments.filter(
    ({ connection }) => connection.phase === "connected",
  );
  const showAgentStatus =
    connectedEnvironments.length > 0 &&
    connectedEnvironments.every(({ environmentId }) => {
      const providers = providersByEnvironment.get(environmentId);
      return (
        providers !== undefined &&
        !providers.some(
          (provider) =>
            provider.instanceId !== EXAMPLE_AGENT_INSTANCE_ID &&
            provider.enabled &&
            provider.availability !== "unavailable" &&
            provider.auth.status !== "unauthenticated" &&
            isProviderSnapshotPickerReady(provider) &&
            getDefaultProviderInstanceModel(providers, provider.instanceId) !== undefined,
        )
      );
    });
  const searchableItems = useAvailableSettingsSearchItems();
  const navGroups = settingsNavGroups(useHasSecretProvidersEnvironment());
  const [openedPath, setOpenedPath] = useState<string | null>(null);
  if (openedPath !== activePath) {
    setOpenedPath(activePath);
    if (navGroups.some((group) => group.advanced && group.paths.some((to) => to === activePath))) {
      setAdvancedOpen(true);
    }
  }
  const results = searchSettings(query, searchableItems, m);
  const isSearching = query.trim().length > 0;
  const hasResults = results.length > 0;
  const maxResultIndex = Math.max(results.length - 1, 0);
  // Persist the clamp so a shrink-then-recover of results keeps the clamped highlight.
  if (activeResultIndex > maxResultIndex) {
    setScrollActiveResult(true);
    setActiveResultIndex(maxResultIndex);
  }

  const openList = useEffectEvent(onListOpenChange);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window keydown listener for the find and slash search shortcuts
  useEffect(() => {
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const eventKeys = resolveEventKeys(event);
      const isFindShortcut =
        eventKeys.has("f") && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey;
      // Shift is allowed only when the layout types "/" with it (German Shift+7); Shift on
      // the physical Slash key types "?" or "," instead.
      const isSlashShortcut =
        eventKeys.has("/") &&
        (event.key === "/" || !event.shiftKey) &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey;
      if (!isFindShortcut && !isSlashShortcut) return;

      const target = event.target;
      if (!(target instanceof HTMLElement) || !target.closest("[data-app-modal]")) return;
      if (
        (isSlashShortcut &&
          (target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.isContentEditable)) ||
        target.closest(
          '[role="dialog"]:not([data-app-modal]), [aria-modal="true"]:not([data-app-modal]), [data-slot$="popup"]:not([data-app-modal]), [data-context-menu="true"], [data-keybinding-capture]',
        ) !== null
      ) {
        return;
      }

      event.preventDefault();
      flushSync(() => openList(true));
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const handleSectionClick = (to: SettingsPath) => {
    onListOpenChange(false);
    void navigate({
      to,
      hash: "",
      replace: true,
      hashScrollIntoView: false,
    });
  };

  const clearSearch = () => {
    setQuery("");
    setScrollActiveResult(true);
    setActiveResultIndex(0);
  };
  // A page covers the narrow list, so its search starts empty the next time.
  if (isNarrow && isSearching && !listOpen) clearSearch();
  const handleSearchResultClick = (item: SettingsSearchItem) => {
    onListOpenChange(false);
    const targetId = item.targetId ?? item.id;
    revealSettingsSearchTarget(targetId);
    if (pathname === item.to && currentHash.replace(/^#/, "") === targetId) {
      scrollToSettingsTarget(targetId);
      return;
    }
    void navigate({
      to: item.to,
      hash: targetId,
      replace: true,
      hashScrollIntoView: false,
      state: { settingsTargetHighlight: true },
    });
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape" && (query || event.repeat)) {
      event.preventDefault();
      event.stopPropagation();
      clearSearch();
      return;
    }
    if (results.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      const next = (activeResultIndex + 1) % results.length;
      setScrollActiveResult(true);
      setActiveResultIndex(next);
      const result = results[next];
      if (result) preloadSection(result.to);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      const next = (activeResultIndex - 1 + results.length) % results.length;
      setScrollActiveResult(true);
      setActiveResultIndex(next);
      const result = results[next];
      if (result) preloadSection(result.to);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const result = results[activeResultIndex];
      if (result) handleSearchResultClick(result);
    }
  };

  const handleNavKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (isSearching && event.target instanceof Node && event.currentTarget.contains(event.target)) {
      event.preventDefault();
      event.stopPropagation();
      clearSearch();
      searchInputRef.current?.focus();
      return;
    }
  };

  return (
    <nav
      {...navArea}
      role="navigation"
      onKeyDown={handleNavKeyDown}
      className={cn(
        "flex w-60 shrink-0 flex-col border-e bg-sidebar text-sidebar-foreground @max-3xl/settings-window:w-full @max-3xl/settings-window:border-e-0",
        !listOpen && "@max-3xl/settings-window:hidden",
      )}
    >
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-sidebar-border ps-4 pe-2 text-sm font-medium @min-3xl/settings-window:hidden">
        <T>Settings</T>
        {closeButton}
      </header>
      <SidebarContent className="overflow-x-hidden">
        <SidebarGroup>
          <div className="flex flex-col gap-2">
            <div className="flex h-8 items-center gap-2 rounded-md px-2 py-1.5 text-sm font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground">
              <SearchIcon className="size-4 shrink-0 text-sidebar-muted-foreground" />
              {/* Native search inputs clear on Escape even during IME composition. */}
              <SidebarInput
                ref={searchInputRef}
                nativeInput
                type="text"
                value={query}
                onChange={(event) => {
                  setQuery(event.currentTarget.value);
                  setScrollActiveResult(true);
                  setActiveResultIndex(0);
                }}
                onKeyDown={handleSearchKeyDown}
                placeholder={gt`Search`}
                aria-label={gt`Search settings`}
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={isSearching && hasResults}
                aria-controls={isSearching && hasResults ? "settings-search-results" : undefined}
                aria-activedescendant={
                  isSearching && results[activeResultIndex]
                    ? `settings-search-result-${results[activeResultIndex].id}`
                    : undefined
                }
                className="min-w-0 flex-1"
              />
              {isSearching ? (
                <Button
                  type="button"
                  size="icon-micro"
                  variant="ghost-muted"
                  className="shrink-0"
                  aria-label={gt`Clear settings search`}
                  onClick={() => {
                    clearSearch();
                    searchInputRef.current?.focus();
                  }}
                >
                  <XIcon className="size-3" />
                </Button>
              ) : (
                <Kbd>/</Kbd>
              )}
            </div>
            {isSearching && results.length === 0 ? (
              <div className="flex flex-col items-center gap-2 px-2 py-6 text-center text-xs text-sidebar-muted-foreground">
                <p role="status">
                  <T>No settings found</T>
                </p>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => openCommandPalette({ query: query.trim() })}
                >
                  <T>Search everywhere</T>
                </Button>
              </div>
            ) : null}
            {isSearching ? (
              <SidebarMenu
                id={hasResults ? "settings-search-results" : undefined}
                role={hasResults ? "listbox" : undefined}
                aria-label={hasResults ? gt`Settings search results` : undefined}
              >
                {results.map((item, index) => (
                  <SidebarMenuItem
                    key={item.id}
                    role="presentation"
                    ref={
                      scrollActiveResult && index === activeResultIndex
                        ? scrollIntoNearestView
                        : undefined
                    }
                  >
                    <SidebarMenuButton
                      id={`settings-search-result-${item.id}`}
                      role="option"
                      aria-selected={index === activeResultIndex}
                      tabIndex={-1}
                      size="sm"
                      isActive={index === activeResultIndex}
                      className="h-auto min-h-10"
                      onMouseMove={() => {
                        setScrollActiveResult(false);
                        setActiveResultIndex(index);
                      }}
                      onPointerEnter={() => preloadSection(item.to)}
                      onClick={() => handleSearchResultClick(item)}
                    >
                      <PickerRowContent
                        icon={<SettingsSectionIcon to={item.to} />}
                        title={
                          <span className="truncate text-sm font-medium text-sidebar-foreground">
                            {m(item.title)}
                          </span>
                        }
                        description={
                          <span className="truncate text-2xs text-sidebar-muted-foreground">
                            {m(SETTINGS_SECTION_LABELS[item.to])}
                          </span>
                        }
                      />
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            ) : (
              <div className="flex flex-col gap-4">
                <div onKeyDown={handleSettingsSectionKeyDown} className="flex flex-col gap-4">
                  {mcpIssues.map(({ environmentId, label, failures }) => {
                    const count = new Set(
                      failures.map(({ definedBy, projectId, name }) =>
                        JSON.stringify([definedBy, projectId, name]),
                      ),
                    ).size;
                    const message = gt`${plural(
                      { count },
                      {
                        one: part`${{ count }} MCP server needs attention`,
                        other: part`${{ count }} MCP servers need attention`,
                      },
                    )}`;
                    return (
                      <SidebarMenu key={environmentId}>
                        <SidebarMenuItem>
                          <SidebarMenuButton
                            size="lg"
                            aria-label={mcpIssues.length > 1 ? `${message} (${label})` : message}
                            onClick={() => {
                              onListOpenChange(false);
                              void navigate({
                                to: "/settings/tools",
                                search: { machine: environmentId },
                                replace: true,
                              });
                            }}
                          >
                            <span className="shrink-0 text-warning">
                              <CircleAlertIcon className="size-4" />
                            </span>
                            <span className="min-w-0 text-xs">
                              <span className="block whitespace-normal leading-tight">
                                {message}
                              </span>
                              {mcpIssues.length > 1 ? (
                                <span className="block truncate text-muted-foreground">
                                  {label}
                                </span>
                              ) : null}
                            </span>
                          </SidebarMenuButton>
                        </SidebarMenuItem>
                      </SidebarMenu>
                    );
                  })}
                  {navGroups.map((group, index) => (
                    <div key={mSource(group.heading)} className="flex flex-col gap-1">
                      {group.advanced ? (
                        <SidebarMenu>
                          <SidebarMenuItem>
                            <SidebarMenuButton
                              id={`settings-nav-group-${index}`}
                              data-settings-section="advanced"
                              aria-expanded={advancedOpen}
                              onClick={() => setAdvancedOpen(!advancedOpen)}
                            >
                              <ChevronRightIcon
                                className={cn(
                                  "transition-transform motion-move motion-reduce:transition-none",
                                  advancedOpen && "rotate-90",
                                )}
                              />
                              <span className="truncate">{m(group.heading)}</span>
                            </SidebarMenuButton>
                          </SidebarMenuItem>
                        </SidebarMenu>
                      ) : (
                        <h3
                          id={`settings-nav-group-${index}`}
                          className="px-2 text-xs font-medium text-sidebar-muted-foreground"
                        >
                          {m(group.heading)}
                        </h3>
                      )}

                      {/* The heading stays outside the group it names so NVDA does not read the name twice. */}
                      {group.advanced && !advancedOpen ? null : (
                        <div
                          role="group"
                          aria-labelledby={`settings-nav-group-${index}`}
                          ref={group.advanced ? scrollIntoNearestView : undefined}
                        >
                          <SidebarMenu>
                            {group.paths.map((to) => {
                              const Icon = SETTINGS_SECTION_ICONS[to];
                              const isActive = activePath === to || activePath.startsWith(`${to}/`);
                              return (
                                <SidebarMenuItem key={to}>
                                  <SidebarMenuButton
                                    data-settings-section={to}
                                    aria-current={isActive ? "page" : undefined}
                                    isActive={isActive}
                                    onPointerEnter={() => preloadSection(to)}
                                    onFocus={() => preloadSection(to)}
                                    onClick={() => handleSectionClick(to)}
                                  >
                                    <Icon />
                                    <span className="truncate">{m(SETTINGS_NAV_LABELS[to])}</span>
                                    {to === "/settings/providers" && showAgentStatus ? (
                                      <span
                                        role="img"
                                        aria-label={gt`No agent is ready`}
                                        className="ms-auto size-1.5 shrink-0 rounded-full bg-warning"
                                      />
                                    ) : null}
                                  </SidebarMenuButton>
                                </SidebarMenuItem>
                              );
                            })}
                          </SidebarMenu>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton onClick={() => void openHelp()}>
              <CircleHelpIcon />
              <span className="truncate">
                <T>Help</T>
              </span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
        <Suspense fallback={null}>
          <T3ConnectSidebarSignIn />
        </Suspense>
        <Suspense fallback={null}>
          <T3ConnectSidebarAvatar />
        </Suspense>
      </SidebarFooter>
    </nav>
  );
}
