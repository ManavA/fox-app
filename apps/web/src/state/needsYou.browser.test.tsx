/* oxlint-disable t3code/no-mock-soup-in-tests -- The fake environment has one computer. This feeds the same chats of two to the list, the alert, the key and the count. */
import { RegistryContext } from "@effect/atom-react";
import {
  isShownUnderParent,
  pendingSubagentRequestsByThread,
  subagentRequest,
} from "@t3tools/client-runtime/state/threads";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { presentThreadShell } from "@t3tools/client-runtime/state/models";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { Goal } from "@t3tools/contracts/goal";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { AnyRouter } from "@tanstack/react-router";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";

import { fakeTimers, render, stubGlobal } from "../../test/render";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { startThreadNotifications } from "../components/ThreadNotificationCoordinator";
import { AttentionListRow } from "../components/peek/AttentionList";
import { attentionItemsAtom, chatNeedsAtom } from "./attention";
import { readNextAgentNeedingYou, useAgentSections } from "./agentList";

type Raw = OrchestrationV2ThreadShell;
const mac = EnvironmentId.make("mac");
const studio = EnvironmentId.make("studio");
const at = DateTime.makeUnsafe("2026-12-30T10:00:00Z");
const ended = DateTime.makeUnsafe("2026-12-30T10:05:00Z");
const asked = DateTime.makeUnsafe("2026-12-30T10:10:00Z");
const NOW = "2026-12-30T10:17:00.000Z";
const later = DateTime.makeUnsafe("2026-12-30T11:00:00Z");

const world = {
  environments: Atom.make<ReadonlyArray<EnvironmentId>>([mac]),
  offline: Atom.make<ReadonlyArray<EnvironmentId>>([]),
  threads: Atom.family((_: EnvironmentId) => Atom.make<ReadonlyArray<Raw>>([])),
  goals: Atom.make<ReadonlyMap<string, Goal>>(new Map()),
  races: Atom.make<ReadonlyMap<string, "working" | "choose">>(new Map()),
  nothing: Atom.make<ReadonlySet<string>>(new Set<string>()),
};
const shellOf = Atom.family((id: EnvironmentId) =>
  Atom.make((get) => ({
    status: get(world.offline).includes(id) ? "cached" : "live",
    snapshot: Option.some({ threads: get(world.threads(id)) }),
  })),
);
const connected = Atom.make((get) =>
  get(world.environments).filter((id) => !get(world.offline).includes(id)),
);
const underParent = Atom.make(
  (get) =>
    new Set(
      get(world.environments).flatMap((id) =>
        get(world.threads(id)).flatMap((raw) =>
          raw.delegatedFrom ? [threadKey({ environmentId: id, threadId: raw.id })] : [],
        ),
      ),
    ),
);
const cardless = (raw: Raw) => (raw.pendingRuntimeRequest === null ? subagentRequest(raw) : null);
const rolledUp = Atom.family((id: EnvironmentId) =>
  Atom.make((get) =>
    pendingSubagentRequestsByThread(
      get(world.threads(id)),
      get(world.environments).flatMap((runsIn) =>
        get(world.threads(runsIn)).flatMap((raw) => {
          const request = cardless(raw);
          return raw.delegatedFrom?.environmentId === id && request !== null
            ? [{ parentThreadId: raw.delegatedFrom.threadId, request: { request, ask: null } }]
            : [];
        }),
      ),
      cardless,
    ),
  ),
);
const visible = Atom.make((get) =>
  get(world.environments).flatMap((id) =>
    get(world.threads(id))
      .filter(
        (raw) =>
          raw.lineage.sideChat !== true &&
          !isShownUnderParent(
            { environmentId: id, threadId: raw.id },
            raw.lineage,
            get(underParent),
          ),
      )
      .map((raw) => presentThreadShell(id, raw, (get(rolledUp(id)).get(raw.id) ?? null) as never)),
  ),
);

// Modules read some of these while they load, before `world` exists, so those get an atom of their own.
vi.mock(import("./shell"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentShell: {
      ...actual.environmentShell,
      stateValueAtom: ((id: EnvironmentId) => shellOf(id)) as never,
    },
  };
});
vi.mock(import("./presentation"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentSummaries: {
      ...actual.environmentSummaries,
      get connectedEnvironmentIdsAtom() {
        return connected as never;
      },
      get environmentIdsAtom() {
        return world.environments as never;
      },
      get identitiesAtom() {
        return Atom.map(world.environments, (ids) =>
          ids.map((environmentId) => ({
            environmentId,
            label: environmentId === mac ? "Laptop" : "Studio",
          })),
        ) as never;
      },
    },
  };
});
vi.mock(import("./threads"), async (original) => {
  const { make } = await import("effect/reactivity/Atom");
  const actual = await original();
  return {
    ...actual,
    environmentThreadShells: {
      ...actual.environmentThreadShells,
      rolledUpAlertRequestsAtom: ((id: EnvironmentId) => rolledUp(id)) as never,
      get delegatedUnderParentAtom() {
        return underParent as never;
      },
      visibleThreadShellsAtom: make((get) => get(visible)) as never,
      get hiddenThreadKeysAtom() {
        return world.nothing as never;
      },
    },
  };
});
vi.mock(import("./raceStatuses"), async () => {
  const { make } = await import("effect/reactivity/Atom");
  return { sidebarRaceStatusesAtom: make((get) => get(world.races)) as never };
});
vi.mock(import("../components/goal/threadGoals"), async (original) => {
  const { make } = await import("effect/reactivity/Atom");
  return { ...(await original()), allGoalsAtom: make((get) => get(world.goals)) };
});
vi.mock(import("../hooks/useSettings"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    getClientSettings: () => ({
      ...actual.getClientSettings(),
      notificationMode: "notifications" as const,
      needsYouAlert: "quiet" as const,
      doneAlert: "quiet" as const,
      failedAlert: "quiet" as const,
      inAppNotificationsEnabled: false,
    }),
  };
});

const raw = (id: string, overrides: object = {}): Raw =>
  ({
    id,
    projectId: "project",
    title: id,
    providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "model" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    latestRunId: `run-${id}`,
    activeRunId: `run-${id}`,
    status: "running",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: at,
    updatedAt: at,
    latestRunRequestedAt: at,
    latestRunStartedAt: at,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: at,
    deletedAt: null,
    ...overrides,
  }) as unknown as Raw;
const over = (status: string, extra: object = {}) => ({
  status,
  activeRunId: null,
  latestRunCompletedAt: ended,
  updatedAt: ended,
  ...extra,
});
const request = (kind: string) => ({
  pendingRuntimeRequest: { id: `request-${kind}`, kind, createdAt: ended },
});
const worker = {
  parentThreadId: "parent",
  rootThreadId: "parent",
  relationshipToParent: "subagent",
};

class SentNotification extends EventTarget {
  static permission = "granted";
  static sent: string[] = [];
  close = () => {};
  constructor(title: string) {
    super();
    SentNotification.sent.push(title);
  }
}

function setup() {
  const stack = new AsyncDisposableStack();
  stack.use(fakeTimers());
  vi.setSystemTime(Date.parse(NOW));
  SentNotification.sent = [];
  stack.use(stubGlobal("Notification", SentNotification));
  stack.use(vi.spyOn(document, "hasFocus").mockReturnValue(false));
  const set = appAtomRegistry.set.bind(appAtomRegistry);
  set(world.environments, [mac]);
  set(world.offline, []);
  set(world.goals, new Map());
  set(world.races, new Map());
  set(world.threads(studio), []);
  set(world.threads(mac), [raw("chat")]);
  const router = {
    state: { matches: [{ params: {} }] },
    navigate: vi.fn(),
    subscribe: () => () => {},
  } as unknown as AnyRouter;
  stack.defer(startThreadNotifications(appAtomRegistry, router));
  return {
    set,
    /** Lets a batch of alerts out, then asks the four places that say who needs the person. */
    ask: async () => {
      await vi.advanceTimersByTimeAsync(2_500);
      await using screen = await render(
        <RegistryContext value={appAtomRegistry}>
          <NeedsYouList />
        </RegistryContext>,
      );
      return {
        count: appAtomRegistry.get(attentionItemsAtom).length,
        list: screen.container.textContent,
        key: readNextAgentNeedingYou(null)?.threadId ?? "",
        alerts: SentNotification.sent.splice(0),
      };
    },
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
  };
}

function NeedsYouList() {
  const threads = appAtomRegistry.get(visible);
  const sections = useAgentSections({
    enabled: true,
    hold: false,
    threads,
    allThreads: threads,
    raceStatuses: appAtomRegistry.get(world.races),
    openThreadKey: null,
    openTabKeys: [],
    now: NOW,
    showSubagents: false,
  });
  return sections
    ?.find(({ state }) => state === "needs-you")
    ?.threads.map(({ id }) => id)
    .join(",");
}

const goal = (status: string, stopReason: string | null) =>
  new Map([
    [
      "mac:chat",
      {
        goalId: "goal",
        threadId: "chat",
        status,
        stopReason,
        endedAt: status === "active" ? null : "2026-12-30T10:06:00Z",
        missing: [],
      } as unknown as Goal,
    ],
  ]);

it.each<[string, Raw, { goal?: string; race?: "working" | "choose" }, string | null]>([
  ["works", raw("chat", { updatedAt: ended }), {}, null],
  ["asks for approval", raw("chat", request("command")), {}, "chat asks for permission"],
  ["asks a question", raw("chat", request("user_input")), {}, "chat has a question"],
  [
    "has a message of a guest",
    raw("chat", { pendingGuestMessageCount: 1 }),
    {},
    "chat: A guest sent a message",
  ],
  ["failed", raw("chat", over("failed")), {}, "chat failed"],
  ["failed and was opened", raw("chat", over("failed", { lastVisitedAt: later })), {}, null],
  [
    "failed and was put away",
    raw("chat", over("failed", { settledOverride: "settled" })),
    {},
    null,
  ],
  ["finished", raw("chat", over("completed")), {}, null],
  ["was stopped", raw("chat", over("interrupted")), {}, null],
  [
    "has a finished plan",
    raw("chat", over("completed", { interactionMode: "plan", hasActionableProposedPlan: true })),
    {},
    "chat: Plan ready",
  ],
  [
    "has a finished plan for later",
    raw(
      "chat",
      over("completed", {
        interactionMode: "plan",
        hasActionableProposedPlan: true,
        snoozedAt: ended,
        snoozedUntil: later,
      }),
    ),
    {},
    null,
  ],
  [
    "has a question for later",
    raw("chat", { ...request("user_input"), snoozedAt: asked, snoozedUntil: later }),
    {},
    null,
  ],
  [
    "has results to compare for later",
    raw("chat", over("completed", { snoozedAt: ended, snoozedUntil: later })),
    { race: "choose" },
    null,
  ],
  [
    "has a guest after it was stopped",
    raw("chat", over("interrupted", { latestRunStopRequested: true, pendingGuestMessageCount: 1 })),
    {},
    "chat: A guest sent a message",
  ],
  [
    "asks for approval after it was put away",
    raw("chat", { ...request("command"), settledOverride: "settled" }),
    {},
    "chat asks for permission",
  ],
  [
    "still has the request of the run that is being stopped",
    raw("chat", { ...request("command"), latestRunStopRequested: true }),
    {},
    null,
  ],
  [
    "missed its goal",
    raw("chat", over("completed")),
    { goal: "stopped" },
    "chat: Goal not reached",
  ],
  ["reached its goal", raw("chat", over("completed")), { goal: "reached" }, null],
  [
    "has results to compare",
    raw("chat", over("completed")),
    { race: "choose" },
    "chat: Choose a result",
  ],
])(
  "a chat that %s gets one answer from list, alert, key and count",
  async (_, chat, more, alert) => {
    await using app = setup();
    if (more.goal) app.set(world.goals, goal("active", null));
    if (more.race) app.set(world.races, new Map([["mac:chat", "working"]]));
    await app.ask();
    app.set(world.threads(mac), [chat]);
    if (more.goal) app.set(world.goals, goal(more.goal, more.goal === "stopped" ? "stuck" : null));
    if (more.race) app.set(world.races, new Map([["mac:chat", more.race]]));
    const { alerts, ...answer } = await app.ask();
    expect(answer).toEqual(
      alert === null ? { count: 0, list: "", key: "" } : { count: 1, list: "chat", key: "chat" },
    );
    expect(alerts.filter((title) => !/completed$/.test(title))).toEqual(
      alert === null ? [] : [alert],
    );
    if (alert !== null) expect(alerts).toHaveLength(1);
  },
);

it.each([mac, studio])(
  "shows one row for a worker that asks on %s, until it is answered",
  async (on) => {
    await using app = setup();
    const parent = raw("parent");
    const link = (id: string, extra: object) =>
      raw(
        id,
        on === mac
          ? { lineage: worker, ...extra }
          : { delegatedFrom: { environmentId: mac, threadId: "parent" }, ...extra },
      );
    const place = (asking: object) => {
      const workers = [link("asks", asking), link("done", over("completed"))];
      app.set(world.threads(mac), on === mac ? [parent, ...workers] : [parent]);
      app.set(world.threads(studio), on === mac ? [] : workers);
    };
    if (on === studio) app.set(world.environments, [mac, studio]);
    place({});
    await app.ask();
    place(request("command"));
    expect(await app.ask()).toEqual({
      count: 1,
      list: "parent",
      key: "parent",
      alerts: ["asks asks for permission"],
    });
    const [item] = appAtomRegistry.get(attentionItemsAtom);
    await using row = await render(<AttentionListRow item={item!} onOpen={() => {}} />);
    await expect.element(row.getByText("parent · asks")).toBeVisible();
    await expect.element(row.getByText("12m")).toBeVisible();
    expect(row.container.textContent?.includes("Studio")).toBe(on === studio);
    place({});
    expect(await app.ask()).toEqual({ count: 0, list: "", key: "", alerts: [] });
  },
);

const sideChat = { parentThreadId: "parent", rootThreadId: "parent", sideChat: true };
const waits = {
  pendingBackgroundTasks: [
    {
      id: "wait",
      kind: "command",
      label: "Sign in",
      needsUserAction: true,
      needsUserActionAt: "2026-12-30T10:10:00.000Z",
    },
  ],
};
const sinceOf = () =>
  appAtomRegistry
    .get(attentionItemsAtom)
    .map(({ since }) => since && new Date(since).toISOString());

it("shows a side chat's request on a parent that was stopped, with the time it was asked", async () => {
  await using app = setup();
  const parent = raw("parent", over("interrupted", { latestRunStopRequested: true }));
  app.set(world.threads(mac), [parent, raw("side", { lineage: sideChat })]);
  await app.ask();
  app.set(world.threads(mac), [
    parent,
    raw("side", {
      lineage: sideChat,
      pendingRuntimeRequest: { id: "request", kind: "command", createdAt: asked },
    }),
  ]);
  expect(await app.ask()).toEqual({
    count: 1,
    list: "parent",
    key: "parent",
    alerts: ["parent asks for permission"],
  });
  expect(sinceOf()).toEqual(["2026-12-30T10:10:00.000Z"]);
});

it("moves a worker's wait to the worker while its parent's computer is away", async () => {
  await using app = setup();
  app.set(world.environments, [mac, studio]);
  app.set(world.threads(mac), [raw("parent", over("completed"))]);
  const link = { delegatedFrom: { environmentId: mac, threadId: "parent" } };
  app.set(world.threads(studio), [raw("worker", link)]);
  await app.ask();
  app.set(world.threads(studio), [raw("worker", { ...link, ...waits })]);
  const asks = await app.ask();
  expect(asks.count).toBe(1);
  expect(asks.key).toBe("parent");
  expect(asks.alerts).toHaveLength(1);
  app.set(world.offline, [mac]);
  const { alerts } = await app.ask();
  expect(appAtomRegistry.get(attentionItemsAtom).map(({ name }) => name)).toEqual(["worker"]);
  expect(alerts).toEqual([]);
  expect(sinceOf()).toEqual(["2026-12-30T10:10:00.000Z"]);
});

it("dates a guest's message, and leaves the time out where the server has none", async () => {
  await using app = setup();
  app.set(world.threads(mac), [raw("chat", over("completed", { pendingGuestMessageCount: 1 }))]);
  expect(sinceOf()).toEqual([undefined]);
  app.set(world.threads(mac), [
    raw(
      "chat",
      over("completed", {
        pendingGuestMessageCount: 1,
        pendingGuestMessageAt: "2026-12-30T10:10:00.000Z",
      }),
    ),
  ]);
  expect(sinceOf()).toEqual(["2026-12-30T10:10:00.000Z"]);
});

it("brings a snoozed plan back at its time without any other change", async () => {
  await using app = setup();
  const plan = { interactionMode: "plan", hasActionableProposedPlan: true };
  app.set(world.threads(mac), [
    raw("chat", over("completed", { ...plan, snoozedAt: ended, snoozedUntil: later })),
  ]);
  expect((await app.ask()).count).toBe(0);
  await vi.advanceTimersByTimeAsync(43 * 60_000);
  expect(appAtomRegistry.get(attentionItemsAtom)).toHaveLength(1);
});

it("keeps the list when a chat changes that asks for nothing", async () => {
  await using app = setup();
  const waiting = raw("chat", request("command"));
  app.set(world.threads(mac), [waiting, raw("other")]);
  const before = appAtomRegistry.get(attentionItemsAtom);
  const answers = appAtomRegistry.get(chatNeedsAtom(mac)).byId;
  app.set(world.threads(mac), [waiting, raw("other", { itemCount: 2 })]);
  expect(appAtomRegistry.get(attentionItemsAtom)).toBe(before);
  const next = appAtomRegistry.get(chatNeedsAtom(mac)).byId;
  expect(next.get(waiting.id)).toBe(answers.get(waiting.id));
});
