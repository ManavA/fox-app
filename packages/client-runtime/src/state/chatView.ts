import type { ClientSettings, ClientSettingsPatch } from "@t3tools/contracts/settings";
import * as DateTime from "effect/DateTime";

import { scopedThreadKey, scopeThreadRef } from "../environment/scoped.ts";

import type { EnvironmentThreadShell } from "./models.ts";
import { adjacentGroupMembers } from "./threadGroups.ts";
import { resolveThreadActivityTimestamp } from "./threadSort.ts";

export const CHAT_ORGANIZATIONS = ["status", "project", "date", "list"] as const;
export type ChatOrganization = (typeof CHAT_ORGANIZATIONS)[number];
export type ChatSort = "activity" | "created" | "name" | "manual";

/** The orders that mean something in each organization. */
export const CHAT_SORTS: Readonly<Record<ChatOrganization, readonly ChatSort[]>> = {
  status: ["activity", "created", "name"],
  project: ["activity", "created", "name", "manual"],
  date: ["activity", "name"],
  list: ["activity", "created", "name", "manual"],
};
const START_SORT: Readonly<Record<ChatOrganization, ChatSort>> = {
  status: "activity",
  project: "activity",
  date: "activity",
  list: "manual",
};

type OrganizationSettings = Pick<
  ClientSettings,
  "sidebarAgentsByState" | "sidebarByDate" | "boringSidebarEnabled" | "sidebarViewPicked"
>;
type SortSettings = Pick<ClientSettings, "sidebarSortBy" | "sidebarProjectSortOrder">;
export type ChatViewSettings = OrganizationSettings &
  SortSettings &
  Pick<
    ClientSettings,
    | "sidebarShowFinished"
    | "sidebarShowHelpers"
    | "sidebarShowEmptyProjects"
    | "boringSidebarMultilineRows"
  >;

/** With `tabs`, the window lists chats by status until the person picks a view. */
export function chatOrganization(settings: OrganizationSettings, tabs = false): ChatOrganization {
  if (settings.sidebarAgentsByState || (tabs && !settings.sidebarViewPicked)) return "status";
  if (settings.sidebarByDate) return "date";
  return settings.boringSidebarEnabled ? "project" : "list";
}

export function organizationPatch(organization: ChatOrganization): ClientSettingsPatch {
  switch (organization) {
    case "status":
      return { sidebarViewPicked: true, sidebarAgentsByState: true };
    case "date":
      return { sidebarViewPicked: true, sidebarAgentsByState: false, sidebarByDate: true };
    default:
      return {
        sidebarViewPicked: true,
        sidebarAgentsByState: false,
        sidebarByDate: false,
        boringSidebarEnabled: organization === "project",
      };
  }
}

const PROJECT_SORTS = {
  updated_at: "activity",
  created_at: "created",
  manual: "manual",
} as const satisfies Record<ClientSettings["sidebarProjectSortOrder"], ChatSort>;

export function chatSort(settings: SortSettings, organization: ChatOrganization): ChatSort {
  const saved = settings.sidebarSortBy[organization];
  if (organization === "project")
    return saved === "name" ? "name" : PROJECT_SORTS[settings.sidebarProjectSortOrder];
  return CHAT_SORTS[organization].find((sort) => sort === saved) ?? START_SORT[organization];
}

/** How the chats themselves are ordered. Null keeps the order the list already has. */
export function chatRowSort(settings: SortSettings, organization: ChatOrganization) {
  const sort = chatSort(settings, organization);
  if (sort === "manual") return null;
  // Folders keep their chats by the last message, unless a sort was picked for the chats too.
  if (organization === "project" && settings.sidebarSortBy.project !== sort) return null;
  return sort;
}

export function sortPatch(
  settings: SortSettings,
  organization: ChatOrganization,
  sort: ChatSort,
): ClientSettingsPatch {
  const sidebarSortBy = { ...settings.sidebarSortBy, [organization]: sort };
  if (organization !== "project") return { sidebarSortBy };
  switch (sort) {
    case "name":
      return { sidebarSortBy };
    case "created":
      return { sidebarSortBy, sidebarProjectSortOrder: "created_at" };
    case "manual":
      return { sidebarSortBy, sidebarProjectSortOrder: "manual" };
    case "activity":
      return { sidebarSortBy, sidebarProjectSortOrder: "updated_at" };
  }
}

/** Dragging a project sets By hand, unless the person chose another order. */
export const canDragProjects = (settings: SortSettings) =>
  settings.sidebarProjectSortOrder === "manual"
    ? settings.sidebarSortBy.project !== "name"
    : settings.sidebarSortBy.project === undefined &&
      settings.sidebarProjectSortOrder === "updated_at";

/** The project order is also the order of the folders, so picking one ends a sort by name. */
export const projectOrderPatch = (
  settings: SortSettings,
  order: ClientSettings["sidebarProjectSortOrder"],
): ClientSettingsPatch => ({
  sidebarProjectSortOrder: order,
  sidebarSortBy: Object.fromEntries(
    Object.entries(settings.sidebarSortBy).filter(([organization]) => organization !== "project"),
  ),
});

/** What a new Fox starts with. */
export const DEFAULT_CHAT_VIEW: ChatViewSettings = {
  sidebarAgentsByState: true,
  sidebarByDate: false,
  sidebarViewPicked: false,
  boringSidebarEnabled: true,
  sidebarSortBy: {},
  sidebarProjectSortOrder: "updated_at",
  sidebarShowFinished: true,
  sidebarShowHelpers: true,
  sidebarShowEmptyProjects: true,
  boringSidebarMultilineRows: false,
};

export const isDefaultChatView = (settings: ChatViewSettings, tabs = false) =>
  chatOrganization(settings, tabs) === "status" &&
  CHAT_ORGANIZATIONS.every(
    (organization) => chatSort(settings, organization) === START_SORT[organization],
  ) &&
  settings.sidebarShowFinished &&
  settings.sidebarShowHelpers &&
  settings.sidebarShowEmptyProjects &&
  !settings.boringSidebarMultilineRows;

/** Which switches change something in an organization. */
export const CHAT_VIEW_SWITCHES = {
  sidebarShowFinished: ["status", "project", "date", "list"],
  sidebarShowHelpers: ["status"],
  sidebarShowEmptyProjects: ["status", "project", "date", "list"],
  boringSidebarMultilineRows: ["project", "date"],
} as const satisfies Partial<Record<keyof ChatViewSettings, readonly ChatOrganization[]>>;
export type ChatViewSwitch = keyof typeof CHAT_VIEW_SWITCHES;

export const chatViewSwitches = (organization: ChatOrganization) =>
  (Object.keys(CHAT_VIEW_SWITCHES) as ChatViewSwitch[]).filter((key) =>
    (CHAT_VIEW_SWITCHES[key] as readonly ChatOrganization[]).includes(organization),
  );

/**
 * Keeps a sorted list between calls. When a few items changed, only those find a new place, so
 * one update in a long list costs a few comparisons and no full sort.
 */
export function createKeptOrder<T, V>(options: {
  readonly keyOf: (item: T) => string;
  readonly valueOf: (item: T) => V;
  readonly compare: (left: V, right: V) => number;
}): (items: readonly T[]) => readonly T[] {
  interface Row {
    readonly key: string;
    readonly value: V;
    readonly item: T;
  }
  let last: { items: readonly T[]; rows: Row[]; sorted: readonly T[] } | null = null;
  const compare = (left: Row, right: Row) =>
    options.compare(left.value, right.value) ||
    (left.key < right.key ? -1 : left.key > right.key ? 1 : 0);
  return (items) => {
    if (
      last !== null &&
      last.items.length === items.length &&
      items.every((item, index) => item === last!.items[index])
    )
      return last.sorted;
    const waiting = new Map(
      items.map((item) => {
        const key = options.keyOf(item);
        return [key, { key, value: options.valueOf(item), item }] as const;
      }),
    );
    let rows: Row[] = [];
    for (const { key, value } of last?.rows ?? []) {
      const row = waiting.get(key);
      if (row === undefined || row.value !== value) continue;
      rows.push(row);
      waiting.delete(key);
    }
    if (waiting.size > 8 && waiting.size * 8 > items.length) {
      rows = [...rows, ...waiting.values()].sort(compare);
    } else {
      for (const row of waiting.values()) {
        let low = 0;
        let high = rows.length;
        while (low < high) {
          const middle = (low + high) >> 1;
          if (compare(rows[middle]!, row) < 0) low = middle + 1;
          else high = middle;
        }
        rows.splice(low, 0, row);
      }
    }
    const sorted = rows.map((row) => row.item);
    last = { items, rows, sorted };
    return sorted;
  };
}

type ViewThread = Pick<
  EnvironmentThreadShell,
  | "id"
  | "environmentId"
  | "title"
  | "createdAt"
  | "updatedAt"
  | "latestUserMessageAt"
  | "latestRun"
  | "group"
>;

const names = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
export const compareChatNames = (left: string, right: string) => names.compare(left, right);

const keyOf = (thread: ViewThread) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
const newestFirst = (left: number, right: number) => right - left;
const activityAt = (thread: ViewThread) =>
  Date.parse(resolveThreadActivityTimestamp(thread) ?? thread.createdAt);

/** The same orders for a list that sorts itself. Undefined keeps the order by time. */
export const chatComparer = (sort: ChatSort) =>
  sort === "name"
    ? (left: ViewThread, right: ViewThread) => compareChatNames(left.title, right.title)
    : sort === "created"
      ? (left: ViewThread, right: ViewThread) =>
          Date.parse(right.createdAt) - Date.parse(left.createdAt)
      : undefined;

export function createChatSorter<T extends ViewThread>() {
  const byActivity = createKeptOrder<T, number>({
    keyOf,
    valueOf: activityAt,
    compare: newestFirst,
  });
  const byCreated = createKeptOrder<T, number>({
    keyOf,
    valueOf: (thread) => Date.parse(thread.createdAt),
    compare: newestFirst,
  });
  const byName = createKeptOrder<T, string>({
    keyOf,
    valueOf: (thread) => thread.title,
    compare: compareChatNames,
  });
  return (threads: readonly T[], sort: Exclude<ChatSort, "manual"> | null): readonly T[] =>
    sort === null
      ? threads
      : (sort === "activity" ? byActivity : sort === "created" ? byCreated : byName)(threads);
}

export const CHAT_DATE_GROUPS = ["today", "yesterday", "week", "older"] as const;
export type ChatDateGroup = (typeof CHAT_DATE_GROUPS)[number];

const dayStart = (now: number, days: number, timeZone: DateTime.TimeZone) =>
  DateTime.makeZonedUnsafe(now, { timeZone }).pipe(
    DateTime.startOf("day"),
    DateTime.add({ days }),
    DateTime.toEpochMillis,
  );

/** The start of the day of `now`, in the time zone of this device. */
export const localDayOf = (now: number, timeZone = DateTime.zoneMakeLocal()) =>
  dayStart(now, 0, timeZone);
export const nextLocalDay = (now: number, timeZone = DateTime.zoneMakeLocal()) =>
  dayStart(now, 1, timeZone);

/** Buckets by last activity. Chats keep their order inside a bucket, and empty buckets are left out. */
export function groupChatsByDate<T extends ViewThread>(
  threads: readonly T[],
  day: number,
  timeZone = DateTime.zoneMakeLocal(),
): ReadonlyArray<{ readonly group: ChatDateGroup; readonly threads: readonly T[] }> {
  const starts = [day, dayStart(day, -1, timeZone), dayStart(day, -7, timeZone)];
  const groups = CHAT_DATE_GROUPS.map((group) => ({ group, threads: [] as T[] }));
  for (const thread of threads) {
    const at = activityAt(thread);
    const index = starts.findIndex((start) => at >= start);
    groups[index === -1 ? 3 : index]!.threads.push(thread);
  }
  return groups.filter((group) => group.threads.length > 0);
}

/**
 * Places the pinned and the open chats of an organization. Those that need the person leave their
 * usual place for the section on top; Status has that section already. Pinned chats lead their
 * project, and stay above everything in the other organizations.
 */
export function placeChats<T extends ViewThread>(input: {
  readonly organization: ChatOrganization;
  readonly sort: Exclude<ChatSort, "manual"> | null;
  readonly pinned: readonly T[];
  readonly active: readonly T[];
  readonly working: readonly T[];
  readonly needsYou: ReadonlySet<string>;
  readonly sorter: ReturnType<typeof createChatSorter<T>>;
}): Readonly<Record<"pinned" | "needsYou" | "active" | "working", readonly T[]>> {
  const { organization, pinned, active, working } = input;
  if (organization === "status") return { pinned, needsYou: [], active, working };
  const waits = (thread: T) => input.needsYou.has(keyOf(thread));
  const rests = (thread: T) => !waits(thread);
  const byProject = organization === "project";
  const sorted = input.sorter(active.filter(rests), input.sort);
  return {
    pinned: byProject ? [] : pinned,
    needsYou: [...(byProject ? pinned : []), ...active, ...working].filter(waits),
    active: byProject
      ? [...pinned.filter(rests), ...sorted]
      : organization === "list" && input.sort !== null
        ? adjacentGroupMembers(sorted)
        : sorted,
    working: working.filter(rests),
  };
}
