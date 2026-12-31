import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import * as DateTime from "effect/DateTime";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  canDragProjects,
  CHAT_ORGANIZATIONS,
  CHAT_SORTS,
  chatOrganization,
  chatRowSort,
  chatSort,
  createChatSorter,
  createKeptOrder,
  DEFAULT_CHAT_VIEW,
  groupChatsByDate,
  isDefaultChatView,
  localDayOf,
  nextLocalDay,
  organizationPatch,
  placeChats,
  sortPatch,
} from "./chatView.ts";

type Chat = Parameters<typeof groupChatsByDate>[0][number];
const chat = (id: string, at: string, extra: Partial<Chat> = {}) =>
  ({
    id,
    environmentId: "local",
    title: id,
    createdAt: at,
    updatedAt: at,
    latestUserMessageAt: at,
    latestRun: null,
    ...extra,
  }) as Chat;
const ids = (chats: readonly Chat[]) => chats.map(({ id }) => id).join();

describe("the saved choice", () => {
  it.each(CHAT_ORGANIZATIONS)("turns on exactly %s", (organization) => {
    for (const before of CHAT_ORGANIZATIONS) {
      const settings = { ...DEFAULT_CLIENT_SETTINGS, ...organizationPatch(before) };
      expect(chatOrganization({ ...settings, ...organizationPatch(organization) })).toBe(
        organization,
      );
    }
  });

  it("starts a window with tabs by status, until a view is picked", () => {
    expect(chatOrganization(DEFAULT_CLIENT_SETTINGS)).toBe("project");
    expect(chatOrganization(DEFAULT_CLIENT_SETTINGS, true)).toBe("status");
    const picked = { ...DEFAULT_CLIENT_SETTINGS, ...organizationPatch("project") };
    expect(chatOrganization(picked, true)).toBe("project");
  });

  it("keeps every sort for its own organization", () => {
    let settings = DEFAULT_CLIENT_SETTINGS;
    settings = { ...settings, ...sortPatch(settings, "status", "name") };
    settings = { ...settings, ...sortPatch(settings, "list", "created") };
    settings = { ...settings, ...sortPatch(settings, "project", "manual") };
    expect(CHAT_ORGANIZATIONS.map((organization) => chatSort(settings, organization))).toEqual([
      "name",
      "manual",
      "activity",
      "created",
    ]);
  });

  it.each(CHAT_SORTS.project)("shares %s with the project order", (sort) => {
    const manual = { ...DEFAULT_CLIENT_SETTINGS, sidebarProjectSortOrder: "manual" as const };
    expect(chatSort({ ...manual, ...sortPatch(manual, "project", sort) }, "project")).toBe(sort);
  });

  it("lets a project be dragged until another order was chosen", () => {
    const start = DEFAULT_CLIENT_SETTINGS;
    expect(canDragProjects(start)).toBe(true);
    for (const sort of CHAT_SORTS.project)
      expect(canDragProjects({ ...start, ...sortPatch(start, "project", sort) })).toBe(
        sort === "manual",
      );
  });

  it("leaves the order inside folders alone until a sort is picked", () => {
    const before = { ...DEFAULT_CLIENT_SETTINGS, sidebarProjectSortOrder: "created_at" as const };
    expect(chatSort(before, "project")).toBe("created");
    expect(chatRowSort(before, "project")).toBeNull();
    expect(chatRowSort({ ...before, ...sortPatch(before, "project", "created") }, "project")).toBe(
      "created",
    );
  });

  it("knows the view a new Fox starts with", () => {
    expect(isDefaultChatView({ ...DEFAULT_CLIENT_SETTINGS, ...DEFAULT_CHAT_VIEW })).toBe(true);
    for (const change of [
      organizationPatch("date"),
      sortPatch(DEFAULT_CLIENT_SETTINGS, "list", "name"),
      { sidebarShowFinished: false },
    ])
      expect(
        isDefaultChatView({ ...DEFAULT_CLIENT_SETTINGS, ...DEFAULT_CHAT_VIEW, ...change }),
      ).toBe(false);
  });
});

describe.each(["America/Los_Angeles", "Asia/Kolkata", "Pacific/Auckland"])(
  "date groups in %s",
  (name) => {
    const timeZone = DateTime.zoneMakeNamedUnsafe(name);
    // Clocks change on 8 March in Los Angeles, inside the week before the 14th.
    const local = (month: number, day: number, hour = 0, minute = 0) =>
      DateTime.makeZonedUnsafe(
        { year: 2026, month, day, hour, minute },
        { timeZone, adjustForTimeZone: true },
      );
    const iso = (...at: Parameters<typeof local>) => DateTime.formatIso(local(...at));
    const chats = [
      chat("ahead", iso(3, 15)),
      chat("midnight", iso(3, 14)),
      chat("late", iso(3, 13, 23, 59)),
      chat("two-days", iso(3, 12, 12)),
      chat("seven-days", iso(3, 7)),
      chat("eight-days", iso(3, 6, 23, 59)),
    ];
    const groupsAt = (now: number) =>
      groupChatsByDate(chats, localDayOf(now, timeZone), timeZone).map(
        ({ group, threads }) => `${group}:${ids(threads)}`,
      );

    it("cuts at the midnights of this device", () => {
      expect(groupsAt(local(3, 14, 9).epochMilliseconds)).toEqual([
        "today:ahead,midnight",
        "yesterday:late",
        "week:two-days,seven-days",
        "older:eight-days",
      ]);
    });

    it("moves chats on when the day changes", () => {
      const evening = local(3, 14, 23, 59).epochMilliseconds;
      expect(groupsAt(nextLocalDay(evening, timeZone))).toEqual([
        "today:ahead",
        "yesterday:midnight",
        "week:late,two-days",
        "older:seven-days,eight-days",
      ]);
    });

    it("goes by the last activity, not by when a chat was made", () => {
      const old = chat("old", iso(1, 1), { latestUserMessageAt: iso(3, 14, 8) });
      const day = localDayOf(local(3, 14, 9).epochMilliseconds, timeZone);
      expect(groupChatsByDate([old], day, timeZone)[0]?.group).toBe("today");
    });
  },
);

describe("sorting", () => {
  it("orders by name as a person counts, and by the newest time", () => {
    const sort = createChatSorter<Chat>();
    const chats = [
      chat("a", "2026-01-01T00:00:00Z", { title: "Step 10" }),
      chat("b", "2026-01-03T00:00:00Z", { title: "step 2" }),
      chat("c", "2026-01-02T00:00:00Z", {
        title: "Ärger",
        latestUserMessageAt: "2026-02-01T00:00:00Z",
      }),
    ];
    expect(ids(sort(chats, "name"))).toBe("c,b,a");
    expect(ids(sort(chats, "created"))).toBe("b,c,a");
    expect(ids(sort(chats, "activity"))).toBe("c,b,a");
    expect(sort(chats, null)).toBe(chats);
  });

  it("finds one changed chat a place without sorting 500 again", () => {
    const compare = vi.fn((left: number, right: number) => right - left);
    const order = createKeptOrder<{ id: string; at: number }, number>({
      keyOf: ({ id }) => id,
      valueOf: ({ at }) => at,
      compare,
    });
    let rows = Array.from({ length: 500 }, (_, index) => ({
      id: `chat-${index}`,
      at: (index * 7919) % 500,
    }));
    order(rows);
    for (const [index, at] of [
      [3, 999],
      [499, -1],
      [250, 250.5],
    ] as const) {
      compare.mockClear();
      rows = rows.map((row, position) => (position === index ? { ...row, at } : row));
      const sorted = order(rows);
      expect(compare.mock.calls.length).toBeLessThan(12);
      expect(sorted.map((row) => row.at)).toEqual(
        rows.map((row) => row.at).sort((left, right) => right - left),
      );
    }
    expect(order(rows.slice(1))).toHaveLength(499);
  });
});

it("gives every open chat exactly one place, for each organization and sort", () => {
  const noon = Date.parse("2026-03-18T12:00:00Z");
  const group = { id: "group", name: "Group", icon: null } as unknown as Chat["group"];
  const active = Array.from({ length: 40 }, (_, index) =>
    chat(
      `active-${index}`,
      DateTime.formatIso(DateTime.makeUnsafe(noon - index * 7 * 3_600_000)),
      index % 5 === 0 ? { group } : {},
    ),
  );
  const working = [
    chat("working-1", active[0]!.createdAt),
    chat("working-2", active[1]!.createdAt),
  ];
  const needsYou = new Set([
    "local:active-0",
    "local:active-5",
    "local:active-7",
    "local:working-2",
    "local:pinned-2",
  ]);
  const pinned = [chat("pinned-1", active[30]!.createdAt), chat("pinned-2", active[2]!.createdAt)];
  const all = [...pinned, ...active, ...working].map(({ id }) => id).sort();
  for (const organization of CHAT_ORGANIZATIONS)
    for (const sort of [null, "activity", "created", "name"] as const) {
      const placed = placeChats({
        organization,
        sort,
        pinned,
        active,
        working,
        needsYou,
        sorter: createChatSorter<Chat>(),
      });
      const rows =
        organization === "date"
          ? groupChatsByDate(placed.active, localDayOf(noon)).flatMap(({ threads }) => threads)
          : placed.active;
      expect(
        [...placed.pinned, ...placed.needsYou, ...rows, ...placed.working]
          .map(({ id }) => id)
          .sort(),
      ).toEqual(all);
      expect(placed.needsYou).toHaveLength(
        organization === "status" ? 0 : organization === "project" ? 5 : 4,
      );
    }
});
