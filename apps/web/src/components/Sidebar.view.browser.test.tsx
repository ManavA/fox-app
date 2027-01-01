import {
  CHAT_ORGANIZATIONS,
  CHAT_SORTS,
  organizationPatch,
  sortPatch,
} from "@t3tools/client-runtime/state/chat-view";
import { ProjectId, RunId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

// The thread route loads ChatView lazily; its first transform would eat the test's timeout.
import "~/components/ChatView";
import "~/index.css";
import {
  __setClientSettingsForTests,
  getClientSettings,
  updateClientSettings,
} from "~/hooks/useSettings";
import {
  ENVIRONMENT_ID,
  type FakeDriver,
  type FakeThread,
  dispatchedCommands,
  installFakeEnvironment,
  publishLaunchedThread,
  threadWithHistory,
} from "../../test/fakeEnvironment";
import { layoutIssues } from "../../test/layoutIssues";
import { openApp } from "../../test/openApp";
import { act, fakeTimers, render } from "../../test/render";
import { openCommandPalette } from "../commandPaletteBus";
import { useLocalDay } from "./sidebar/useChatView";

// The socket is the only fake layer.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const WEBSITE = ProjectId.make("website");
const DAY = 86_400_000;
const midnight = DateTime.nowUnsafe().pipe(
  DateTime.setZone(DateTime.zoneMakeLocal()),
  DateTime.startOf("day"),
  DateTime.toEpochMillis,
);
const ago = (days: number) => DateTime.makeUnsafe(midnight - days * DAY + 60_000);
const chat = (name: string, days: number, shell: Partial<OrchestrationV2ThreadShell> = {}) =>
  ({
    ...threadWithHistory(name, 1),
    title: name,
    runs: [],
    items: [],
    shell: {
      createdAt: ago(days + 1),
      updatedAt: ago(days),
      latestUserMessageAt: ago(days),
      lastVisitedAt: DateTime.makeUnsafe(midnight + DAY),
      ...shell,
    },
  }) satisfies FakeThread;
const asks = (summary: string): Partial<OrchestrationV2ThreadShell> => ({
  status: "waiting",
  pendingRuntimeRequest: {
    id: RuntimeRequestId.make(`request-${summary}`),
    kind: "command",
    createdAt: ago(0),
    summary,
  },
});
const LAUNCH = { id: "launch", name: "Launch", icon: null } as unknown as NonNullable<
  OrchestrationV2ThreadShell["group"]
>;
const CHATS = [
  chat("Checkout form", 0, { ...asks("pnpm db:migrate"), group: LAUNCH }),
  chat("Pricing page", 0, { group: LAUNCH, projectId: WEBSITE }),
  chat("Release notes", 1, { group: LAUNCH }),
  chat("Search index", 3),
  chat("Email texts", 5, { projectId: WEBSITE }),
  chat("Old idea", 40),
  chat("Backup script", 60, { status: "running", activityRunStatus: "running" }),
  chat("Road map", 2, { pinnedAt: ago(2) }),
  chat("Later", 2, { snoozedAt: ago(2), snoozedUntil: ago(-30) }),
  chat("Finished one", 4, { settledOverride: "settled", settledAt: ago(4) }),
];
const PROJECTS = {
  extraProjects: [
    { id: WEBSITE, title: "website" },
    { id: ProjectId.make("empty"), title: "empty" },
  ],
};
const NAMES = CHATS.map(({ title }) => title).toSorted();

const openList = (chats: readonly FakeThread[], open: string, settings: object = {}) =>
  openApp(`/${ENVIRONMENT_ID}/${open}`, () => {
    for (const key of Object.keys(localStorage))
      if (key.includes(":sidebar:")) localStorage.removeItem(key);
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
      ...settings,
    });
    expect(chats.some(({ id }) => id === open)).toBe(true);
  });
const rows = () =>
  [...document.querySelectorAll("[data-thread-item]")].map((row) =>
    row.getAttribute("data-thread-item")!.slice(ENVIRONMENT_ID.length + 1),
  );
const order = () =>
  [
    ...document.querySelectorAll(
      "[data-thread-item], [data-testid^=sidebar-date-], [data-testid=sidebar-agents-needs-you]",
    ),
  ]
    .map(
      (row) =>
        row.getAttribute("data-thread-item")?.slice(ENVIRONMENT_ID.length + 1) ??
        `# ${row.getAttribute("data-testid")!.replace(/sidebar-(date|agents)-/, "")}`,
    )
    .join("\n");
const choose = async (name: string) =>
  page.getByRole("menuitemradio", { name, exact: true }).click();
const openMenu = () => page.getByRole("button", { name: "View", exact: true }).click();

const openPhoneList = () =>
  vi.waitFor(
    () =>
      [...document.querySelectorAll<HTMLElement>("[data-slot=sidebar-trigger]")]
        .find((trigger) => trigger.offsetParent !== null)!
        .click(),
    { timeout: 5000 },
  );

it.each(CHAT_ORGANIZATIONS)(
  "lists every chat exactly once by %s, in each sort and switch",
  async (organization) => {
    using _environment = installFakeEnvironment(CHATS, {
      ...PROJECTS,
      settings: { threadGroupsEnabled: true },
    });
    await page.viewport(1400, 1000);
    await using _app = await openList(CHATS, "Search index", organizationPatch("list"));
    for (const shelf of ["settled", "snoozed", "working"])
      localStorage.setItem(`t3code:sidebar:${shelf}-expanded`, "true");
    window.dispatchEvent(new StorageEvent("storage", { key: null }));
    await vi.waitFor(() => expect(rows().toSorted()).toEqual(NAMES), { timeout: 8000 });
    const without = (name: string) => NAMES.filter((other) => other !== name);
    for (const sort of CHAT_SORTS[organization])
      for (const on of [true, false]) {
        updateClientSettings({
          ...organizationPatch(organization),
          ...sortPatch(getClientSettings(), organization, sort),
          sidebarShowFinished: on,
          sidebarShowHelpers: on,
          sidebarShowEmptyProjects: on,
          boringSidebarMultilineRows: !on,
        });
        await vi.waitFor(
          () =>
            expect(rows().toSorted(), `${organization}, ${sort}, ${on}`).toEqual(
              on ? NAMES : without("Finished one"),
            ),
          { timeout: 3000 },
        );
        expect(order()).toMatch(/^Road map\n# needs-you\nCheckout/);
      }
  },
);

it("organizes by date from the menu, and folds a day for that organization only", async () => {
  using _environment = installFakeEnvironment(CHATS, PROJECTS);
  await page.viewport(1400, 1000);
  await using _app = await openList(CHATS, "Search index");
  await openMenu();
  await choose("Date");
  await expect
    .poll(order)
    .toBe(
      "Road map\n# needs-you\nCheckout form\n# today\nPricing page\n# yesterday\nRelease notes\n# week\nSearch index\nEmail texts\n# older\nOld idea\nBackup script",
    );
  await expect
    .element(page.getByRole("menuitemradio", { name: "By hand" }))
    .not.toBeInTheDocument();
  await choose("Name");
  await expect.poll(order).toContain("# older\nBackup script\nOld idea");
  await userEvent.keyboard("{Escape}");
  await page.getByRole("button", { name: /^Last 7 days/ }).click();
  await expect.poll(order).toContain("# week\nSearch index\n# older");
  await page.getByRole("button", { name: /^Needs you/ }).click();
  await expect.poll(order).toContain("# needs-you\n# today");
  await openMenu();
  await choose("Project");
  await expect.poll(order).toContain("# needs-you\nCheckout form");
  await choose("Date");
  await expect.poll(order).toContain("# needs-you\n# today");
});

it("starts from the saved choice, and offers a reset once something was changed", async () => {
  using _environment = installFakeEnvironment(CHATS, PROJECTS);
  await page.viewport(1400, 1000);
  await using _app = await openList(CHATS, "Search index", {
    sidebarAgentsByState: true,
  });
  await openMenu();
  const reset = page.getByRole("menuitem", { name: "Reset to default" });
  await expect
    .element(page.getByRole("menuitemradio", { name: "Status" }))
    .toHaveAttribute("aria-checked", "true");
  await expect.element(reset).not.toBeInTheDocument();
  await page.getByRole("menuitemcheckbox", { name: "Finished chats" }).click();
  await expect.element(page.getByRole("button", { name: /^Done 1/ })).not.toBeInTheDocument();
  await reset.click();
  expect(getClientSettings().sidebarShowFinished).toBe(true);
});

it("works with the keyboard and fits a phone", async () => {
  using _environment = installFakeEnvironment(CHATS, PROJECTS);
  await page.viewport(390, 844);
  await using _app = await openList(CHATS, "Search index");
  await openPhoneList();
  const button = page.getByRole("button", { name: "View", exact: true });
  await expect.element(button).toBeVisible();
  (button.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByRole("menuitemradio", { name: "Status" })).toBeVisible();
  await userEvent.keyboard("{Home}{ArrowDown}{ArrowDown}{Enter}");
  await expect.poll(() => getClientSettings().sidebarByDate).toBe(true);
  await expect.element(page.getByTestId("sidebar-date-today")).toBeInTheDocument();
  expect(layoutIssues(document.querySelector("[data-slot=menu-popup]")!)).toEqual([]);
});

it("moves one updated chat of 500 to its place", async () => {
  const many = Array.from({ length: 500 }, (_, index) => chat(`Chat ${index}`, index % 45));
  using _environment = installFakeEnvironment(many);
  await page.viewport(1400, 1000);
  await using _app = await openList(many, "Chat 7", organizationPatch("date"));
  await expect.poll(order, { timeout: 8000 }).toMatch(/^# today\nChat 0/);
  publishLaunchedThread({
    ...many[44]!,
    id: ThreadId.make("Chat 44"),
    shell: { ...many[44]!.shell, latestUserMessageAt: DateTime.makeUnsafe(midnight + 120_000) },
  });
  await expect.poll(order).toMatch(/^# today\nChat 44\n/);
});

it.each([
  ["group by date", "Group chats by date", { sidebarByDate: true }],
  ["sort by name", "Sort chats by name", { sidebarSortBy: { status: "name" } }],
])("finds %s in the command palette", async (query, title, expected) => {
  using _environment = installFakeEnvironment(CHATS, PROJECTS);
  await page.viewport(1400, 1000);
  await using _app = await openList(CHATS, "Search index", { sidebarAgentsByState: true });
  await expect.element(page.getByRole("button", { name: "View", exact: true })).toBeVisible();
  openCommandPalette({ query });
  await page.getByText(title, { exact: true }).click();
  await expect.poll(getClientSettings).toMatchObject(expected);
});

function Day() {
  return <time>{useLocalDay()}</time>;
}

it("goes to the next day at midnight without a restart", async () => {
  using _timers = fakeTimers({ now: midnight + DAY - 1000 });
  await using screen = await render(<Day />);
  expect(screen.container.textContent).toBe(String(midnight));
  await act(() => vi.advanceTimersByTime(2000));
  expect(Number(screen.container.textContent)).toBeGreaterThan(midnight);
});

it("hides projects without chats by status too, and offers only switches that do something", async () => {
  using _environment = installFakeEnvironment(CHATS, PROJECTS);
  await page.viewport(1400, 1000);
  await using _app = await openList(CHATS, "Search index", { sidebarAgentsByState: true });
  const empty = page.getByTestId("sidebar-empty-project");
  await expect.element(empty).toBeVisible();
  await openMenu();
  const helpers = page.getByRole("menuitemcheckbox", { name: "Helper agents" });
  await expect.element(helpers).toBeVisible();
  await page.getByRole("menuitemcheckbox", { name: "Projects without chats" }).click();
  await expect.element(empty).not.toBeInTheDocument();
  await choose("Date");
  await expect.element(page.getByTestId("sidebar-date-today")).toBeVisible();
  await expect.element(helpers).not.toBeInTheDocument();
  await expect.element(empty).not.toBeInTheDocument();
});

it("keeps finished chats hidden while the only open chat waits for an answer", async () => {
  const chats = [CHATS[0]!, CHATS.at(-1)!];
  using _environment = installFakeEnvironment(chats);
  await page.viewport(1400, 1000);
  await using _app = await openList(chats, "Checkout form", {
    ...organizationPatch("list"),
    sidebarShowFinished: true,
  });
  localStorage.setItem("t3code:sidebar:settled-expanded", "true");
  window.dispatchEvent(new StorageEvent("storage", { key: null }));
  await expect.poll(() => rows().toSorted()).toEqual(["Checkout form", "Finished one"]);
  updateClientSettings({ sidebarShowFinished: false });
  await expect.poll(rows).toEqual(["Checkout form"]);
});

it("keeps the chat of an asking worker under Needs you, with what the worker wants", async () => {
  const lineage = {
    rootThreadId: ThreadId.make("Checkout form"),
    parentThreadId: ThreadId.make("Checkout form"),
    relationshipToParent: "subagent",
  } as const;
  const working = { status: "running", activityRunStatus: "running" } as const;
  const chats = [
    chat("Checkout form", 1, working),
    chat("Write the tests", 0, {
      ...asks("pnpm db:migrate"),
      activityRunStatus: "waiting",
      activeRunId: RunId.make("run-worker"),
      lineage,
    }),
    chat("Check the copy", 0, { lineage }),
    chat("Old idea", 4),
  ];
  using _environment = installFakeEnvironment(chats);
  await page.viewport(1280, 800);
  await using _app = await openList(chats, "Old idea", { sidebarAgentsByState: true });
  await expect
    .element(page.getByTestId("sidebar-agents-needs-you"))
    .toHaveTextContent("Needs you1Next");
  const row = page.elementLocator(
    document.querySelector(`[data-thread-item="${ENVIRONMENT_ID}:Checkout form"]`)!,
  );
  await expect.element(row.getByText("Write the tests wants to run pnpm db:migrate")).toBeVisible();
  expect(row.element().textContent).toMatch(
    /Checkout formWrite the tests wants to run pnpm db:migrate\d+[mhd]$/,
  );
  expect(rows().toSorted()).toEqual(["Checkout form", "Old idea"]);
});

it("keeps a pinned chat in the list when it is marked done under the pointer", async () => {
  await page.viewport(1280, 800);
  const pinned = chat("Road map", 2, { pinnedAt: ago(2) });
  const chats = [pinned, chat("Old idea", 1, { pinnedAt: ago(1) })];
  using _environment = installFakeEnvironment(chats);
  await using _app = await openList(chats, "Old idea", { sidebarAgentsByState: true });
  await expect.poll(rows).toContain("Road map");
  const row = page.elementLocator(
    document.querySelector(`[data-thread-item="${ENVIRONMENT_ID}:Road map"]`)!,
  );
  await row.hover();
  await row.getByRole("button", { name: "Mark chat as done" }).click();
  await expect.poll(() => dispatchedCommands().map(({ type }) => type)).toContain("thread.settle");
  // The row that is under the pointer stays; the section follows once the pointer leaves.
  await expect.element(row.getByRole("button", { name: "Unpin chat" })).not.toBeInTheDocument();
  await expect.element(row).toBeVisible();
  await page.getByRole("textbox").first().hover();
  await expect.element(page.getByRole("button", { name: /^Done/ })).toBeVisible();
});
