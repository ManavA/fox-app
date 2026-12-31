import {
  chatOrganization,
  type ChatOrganization,
  chatRowSort,
  type ChatSort,
  chatSort,
  type ChatViewSettings,
  type ChatViewSwitch,
  DEFAULT_CHAT_VIEW,
  isDefaultChatView,
  localDayOf,
  nextLocalDay,
  organizationPatch,
  sortPatch,
} from "@t3tools/client-runtime/state/chat-view";
import type { ClientSettings } from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";
import {
  type RefObject,
  startTransition,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";

/** Whether the window has chat tabs. A narrow one never does. */
export function useTabsLayout() {
  const wide = useMediaQuery({ min: 640 });
  return useClientSettings((settings) => settings.windowLayout === "tabs") && wide;
}

const selectChatView = (settings: ClientSettings): ChatViewSettings => ({
  sidebarAgentsByState: settings.sidebarAgentsByState,
  sidebarByDate: settings.sidebarByDate,
  sidebarViewPicked: settings.sidebarViewPicked,
  boringSidebarEnabled: settings.boringSidebarEnabled,
  sidebarSortBy: settings.sidebarSortBy,
  sidebarProjectSortOrder: settings.sidebarProjectSortOrder,
  sidebarShowFinished: settings.sidebarShowFinished,
  sidebarShowHelpers: settings.sidebarShowHelpers,
  sidebarShowEmptyProjects: settings.sidebarShowEmptyProjects,
  boringSidebarMultilineRows: settings.boringSidebarMultilineRows,
});

export function useChatView(tabs: boolean) {
  const settings = useClientSettings(selectChatView);
  const organization = chatOrganization(settings, tabs);
  return {
    organization,
    sort: chatSort(settings, organization),
    rowSort: chatRowSort(settings, organization),
    settings,
    changed: !isDefaultChatView(settings, tabs),
    organize: (next: ChatOrganization) => updateClientSettings(organizationPatch(next)),
    sortBy: (sort: ChatSort) => updateClientSettings(sortPatch(settings, organization, sort)),
    toggle: (key: ChatViewSwitch, on: boolean) => updateClientSettings({ [key]: on }),
    reset: () => updateClientSettings(DEFAULT_CHAT_VIEW),
  };
}
export type ChatView = ReturnType<typeof useChatView>;

const Folds = Schema.Record(Schema.String, Schema.Boolean);
const NO_FOLDS: Readonly<Record<string, boolean>> = {};

/** A shelf's open state for each organization. It starts from the state all of them shared. */
export function useShelfExpanded(
  sharedKey: string,
  organization: ChatOrganization,
): [boolean, () => void] {
  const [shared] = useLocalStorage(sharedKey, false, Schema.Boolean);
  const [own, setOwn] = useLocalStorage(`${sharedKey}:by-view`, NO_FOLDS, Folds);
  const expanded = own[organization] ?? shared;
  return [
    expanded,
    () => setOwn((current) => ({ ...current, [organization]: !(current[organization] ?? shared) })),
  ];
}

/** As many rows as fill the window: a card in the one list takes the room of two rows. */
const firstRows = (organization: ChatOrganization) =>
  Math.ceil(window.innerHeight / (organization === "list" ? 72 : 36));
// The first rows slide to their places in this time; more rows would cut that short.
const FIRST_ROWS_MS = 300;

/**
 * Another way to organize or sort moves every row. The rows on screen are drawn at once, the
 * rest right after, so a long list answers as fast as a short one. The open chat stays in view.
 */
export function useViewChange(
  listRef: RefObject<HTMLElement | null>,
  view: Pick<ChatView, "organization" | "sort">,
  openThreadKey: string | null,
  rowCount: number,
) {
  const viewKey = `${view.organization}:${view.sort}`;
  const [drawn, setDrawn] = useState(viewKey);
  const complete = drawn === viewKey;
  const first = firstRows(view.organization);
  const shown = useRef(`${viewKey}:true`);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- draws the rows below the screen once the first ones are painted
  useEffect(() => {
    if (complete) return;
    const timer = setTimeout(() => startTransition(() => setDrawn(viewKey)), FIRST_ROWS_MS);
    return () => clearTimeout(timer);
  }, [complete, viewKey]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the list after the rows of another view are laid out
  useLayoutEffect(() => {
    const now = `${viewKey}:${complete}`;
    if (shown.current === now) return;
    shown.current = now;
    if (openThreadKey === null) return;
    listRef.current
      ?.querySelector(`[data-thread-item="${CSS.escape(openThreadKey)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [complete, listRef, openThreadKey, viewKey]);
  return {
    /** Whether to draw a row now, given how many rows are drawn above it. */
    drawsRow: (above: number, threadKey: string) =>
      complete || above < first || threadKey === openThreadKey,
    /** Changes when the rest of a long list was drawn, which moves nothing the person sees. */
    drawnKey: rowCount > first ? drawn : "",
  };
}

const DATE_FOLDS_KEY = "fox:sidebar:date-groups-folded";
const DateFolds = Schema.Array(Schema.String);
const NO_DATE_FOLDS: readonly string[] = [];

export function useDateFolds() {
  const [folded, setFolded] = useLocalStorage(DATE_FOLDS_KEY, NO_DATE_FOLDS, DateFolds);
  return {
    folded,
    toggle: (group: string) =>
      setFolded((current) =>
        current.includes(group) ? current.filter((name) => name !== group) : [...current, group],
      ),
  };
}

/** The start of the present day. It moves on at midnight, and after a sleep past midnight. */
export function useLocalDay(): number {
  const [day, setDay] = useState(() => localDayOf(Date.now()));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the clock of this device over midnight
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const follow = () => {
      clearTimeout(timer);
      const now = Date.now();
      setDay(localDayOf(now));
      timer = setTimeout(follow, nextLocalDay(now) - now + 50);
    };
    follow();
    document.addEventListener("visibilitychange", follow);
    window.addEventListener("focus", follow);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", follow);
      window.removeEventListener("focus", follow);
    };
  }, []);
  return day;
}
