import type { SubagentRequest } from "@t3tools/client-runtime/state/models";
import type { ThreadPendingApproval } from "@t3tools/client-runtime/state/thread-requests";
import type { AnyRouter } from "@tanstack/react-router";
import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";

import { fakeTimers, stubGlobal } from "../../test/render";
import { RELEASED_COMPLETION_GRACE_MS } from "./ThreadNotificationCoordinator.logic";

const state = vi.hoisted(() => ({
  mode: "notifications",
  inApp: false,
  broadcast: false,
  onlyWhenNeeded: false,
  toast: vi.fn(),
  closeToast: vi.fn(),
  shells: null as unknown as { set: (id: string, value: unknown) => void },
  navigate: vi.fn(),
  respond: vi.fn(),
  approval: null as ThreadPendingApproval | null,
  sound: vi.fn(),
  unlock: vi.fn(),
  badge: vi.fn(),
  settingsListeners: new Set<() => void>(),
}));
vi.mock(import("./ui/toast"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    toastManager: {
      ...actual.toastManager,
      add: state.toast as never,
      close: state.closeToast as never,
    },
  };
});
vi.mock(import("../state/shell"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentShell: {
      ...actual.environmentShell,
      stateValueAtom: ((id: string) => shellAtom(id)) as never,
    },
  };
});
vi.mock(import("../state/presentation"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentSummaries: {
      ...actual.environmentSummaries,
      get identitiesAtom() {
        return identitiesAtom as never;
      },
      // Read lazily: the factory runs before this module's own bindings exist.
      get connectedEnvironmentIdsAtom() {
        return environmentIdsAtom as never;
      },
      get environmentIdsAtom() {
        return environmentIdsAtom as never;
      },
    },
  };
});
vi.mock(import("../state/threads"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    threadEnvironment: {
      ...actual.threadEnvironment,
      respondToApproval: {
        ...actual.threadEnvironment.respondToApproval,
        run: (_, request) => {
          state.respond(request);
          return Effect.succeed({ sequence: 1 });
        },
      },
    },
    environmentThreadDetails: {
      ...actual.environmentThreadDetails,
      pendingRequestsAtom: () => approvalAtom,
    },
    environmentThreadShells: {
      ...actual.environmentThreadShells,
      rolledUpAlertRequestsAtom: (() => noRequestsAtom) as never,
      pendingSubagentRequestsAtom: (() => noRequestsAtom) as never,
      get delegatedUnderParentAtom() {
        return noDelegatedAtom as never;
      },
    },
  };
});
vi.mock(import("../state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: () => true,
}));
vi.mock(import("../state/projects"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentProjects: {
      ...actual.environmentProjects,
      get projectsAtom() {
        return projectsAtom as never;
      },
    },
  };
});
vi.mock(import("../hooks/useSettings"), async (original) => ({
  ...(await original()),
  subscribeClientSettings: ((listener: () => void) => {
    state.settingsListeners.add(listener);
    return () => state.settingsListeners.delete(listener);
  }) as never,
  getClientSettings: (() => ({
    notificationMode: state.mode,
    needsYouAlert:
      state.mode === "sound" ? "off" : state.mode.endsWith("sound") ? "sound" : "quiet",
    doneAlert: state.onlyWhenNeeded ? "off" : state.mode.endsWith("sound") ? "sound" : "quiet",
    failedAlert: "quiet",
    inAppNotificationsEnabled: state.inApp,
    broadcastMode: state.broadcast,
    notificationsOnlyWhenNeeded: state.onlyWhenNeeded,
    sidebarProjectGroupingMode: "repository",
    sidebarProjectGroupingOverrides: {},
  })) as never,
}));
vi.mock(import("../threadNotifications"), async (original) => ({
  ...(await original()),
  playNotificationSound: state.sound,
  unlockNotificationAudio: state.unlock,
  setNotificationBadge: state.badge,
}));

import { selectActiveRightPanelSurface, useRightPanelStore } from "../rightPanelStore";
import { useThreadPopoutStore, type ThreadPopout } from "../threadPopoutStore";
import { useUiStateStore } from "../uiStateStore";
import { startThreadNotifications } from "./ThreadNotificationCoordinator";

let registry: AtomRegistry.AtomRegistry;
const approvalAtom = Atom.make(() => ({
  approvals: state.approval ? [state.approval] : [],
  userInputs: [],
}));

const shellAtom = Atom.family((_id: string) => Atom.make<unknown>(null));
const environmentIdsAtom = Atom.make<ReadonlyArray<string>>([]);
const identitiesAtom = Atom.make([
  { environmentId: "one", label: "Work computer" },
  { environmentId: "two", label: "Home computer" },
]);
const noRequestsAtom = Atom.make<ReadonlyMap<string, SubagentRequest>>(new Map());
const noDelegatedAtom = Atom.make<ReadonlySet<string>>(new Set<string>());
const projectsAtom = Atom.make(
  ["project", "other"].map((id) => ({
    id,
    environmentId: "one",
    title: id,
    workspaceRoot: `/repo/${id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-09-13T07:00:00.000Z",
    updatedAt: "2026-09-13T07:00:00.000Z",
    scripts: [],
  })),
);
state.shells = { set: (id, value) => registry.set(shellAtom(id), value) };

class TestNotification extends EventTarget {
  static permission = "granted";
  static sent: TestNotification[] = [];
  close = vi.fn();
  get tag() {
    return this.options.tag ?? "";
  }
  constructor(
    readonly title: string,
    readonly options: NotificationOptions,
  ) {
    super();
    TestNotification.sent.push(this);
  }
}

const thread = {
  id: "thread",
  title: "Test thread",
  archivedAt: null as string | null,
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  pendingRequestId: "request-1",
  parentThreadId: null as string | null,
  session: null as { status: string } | null,
  latestTurn: { turnId: "turn", state: "running", completedAt: null as string | null },
};
let focused = false;
let visibility = "visible";

const SHELL_NOW = DateTime.makeUnsafe("2026-09-13T07:00:00.000Z");

function toV2ThreadShell(input: typeof thread) {
  const latestTurn = input.latestTurn;
  return {
    id: input.id,
    projectId: "project",
    title: input.title,
    providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: {
      rootThreadId: input.parentThreadId ?? input.id,
      parentThreadId: input.parentThreadId,
      relationshipToParent: input.parentThreadId ? "subagent" : null,
    },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    latestRunId: latestTurn.turnId,
    activeRunId: input.parentThreadId ? latestTurn.turnId : null,
    status:
      latestTurn.state === "completed"
        ? "completed"
        : latestTurn.state === "error" || input.session?.status === "error"
          ? "failed"
          : "running",
    pendingRuntimeRequest: input.hasPendingUserInput
      ? { id: input.pendingRequestId, kind: "user_input", createdAt: SHELL_NOW }
      : input.hasPendingApprovals
        ? { id: input.pendingRequestId, kind: "command", createdAt: SHELL_NOW }
        : null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: SHELL_NOW,
    updatedAt: SHELL_NOW,
    latestRunRequestedAt: SHELL_NOW,
    latestRunStartedAt: SHELL_NOW,
    latestRunCompletedAt: latestTurn.completedAt
      ? DateTime.makeUnsafe(latestTurn.completedAt)
      : undefined,
    archivedAt: input.archivedAt ? DateTime.makeUnsafe(input.archivedAt) : null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
}

function shell(overrides: Partial<typeof thread> = {}, ...others: Partial<typeof thread>[]) {
  return {
    status: "live",
    snapshot: Option.some({
      threads: [overrides, ...others].map((override) =>
        toV2ThreadShell({ ...thread, ...override }),
      ),
    }),
  };
}
// The mocked modules read `state` and the focus flags, so every test resets them before
// starting the service.
const flushAlerts = () => vi.advanceTimersByTimeAsync(2_000);

function setup() {
  vi.clearAllMocks();
  const stack = new AsyncDisposableStack();
  registry = AtomRegistry.make();
  const testRegistry = registry;
  stack.defer(() => testRegistry.dispose());
  stack.use(fakeTimers());
  state.mode = "notifications";
  state.approval = null;
  state.inApp = false;
  state.broadcast = false;
  state.onlyWhenNeeded = false;
  state.settingsListeners.clear();
  useUiStateStore.setState({ sidebarProjectScopeKeys: [] });
  stack.defer(() => useUiStateStore.setState({ sidebarProjectScopeKeys: [] }));
  registry.set(environmentIdsAtom, ["one", "two"]);
  registry.set(noRequestsAtom, new Map());
  state.shells.set("one", shell());
  state.shells.set("two", shell());
  focused = false;
  visibility = "visible";
  TestNotification.permission = "granted";
  TestNotification.sent = [];
  stack.use(stubGlobal("Notification", TestNotification));
  stack.use(vi.spyOn(window, "focus").mockImplementation(() => undefined));
  stack.use(vi.spyOn(document, "hasFocus").mockImplementation(() => focused));
  stack.use(
    vi
      .spyOn(document, "visibilityState", "get")
      .mockImplementation(() => visibility as DocumentVisibilityState),
  );
  const routeListeners = new Set<() => void>();
  const route = { params: {} as Record<string, string> };
  const router = {
    state: { matches: [route] },
    navigate: state.navigate,
    subscribe: (_event: string, listener: () => void) => {
      routeListeners.add(listener);
      return () => routeListeners.delete(listener);
    },
  } as unknown as AnyRouter;
  return {
    start: () => {
      stack.defer(startThreadNotifications(testRegistry, router));
    },
    setEnvironmentIds: (ids: ReadonlyArray<string>) => testRegistry.set(environmentIdsAtom, ids),
    openThread: (environmentId: string, threadId: string) => {
      route.params = { environmentId, threadId };
      for (const listener of routeListeners) listener();
    },
    changeSettings: () => {
      for (const listener of state.settingsListeners) listener();
    },
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
  };
}

it("notifies for a request added while a cursor-only snapshot keeps the thread list", async () => {
  await using app = setup();
  const initial = shell();
  app.setEnvironmentIds(["one"]);
  state.shells.set("one", initial);
  app.start();

  state.shells.set("one", {
    ...initial,
    snapshot: Option.map(initial.snapshot, (value) => ({ ...value, snapshotSequence: 1 })),
  });
  registry.set(noRequestsAtom, new Map([["thread", { request: "approval", ask: null }]]));
  await flushAlerts();
  expect(TestNotification.sent).toHaveLength(1);
  expect(TestNotification.sent[0]?.title).toBe("Test thread asks for permission");
});

it.each(["hasPendingApprovals"] as const)(
  "badges %s and clears when notifications are disabled",
  async (flag) => {
    await using app = setup();
    app.start();
    state.shells.set("one", shell({ [flag]: true }));
    await flushAlerts();
    expect(TestNotification.sent).toHaveLength(1);
    expect(state.badge).toHaveBeenLastCalledWith(1);
    const notification = TestNotification.sent[0]!;
    notification.dispatchEvent(new Event("click"));
    expect(state.navigate).toHaveBeenCalledWith({
      to: "/$environmentId/$threadId",
      params: { environmentId: EnvironmentId.make("one"), threadId: "thread" },
    });
    state.mode = "sound";
    app.changeSettings();
    expect(state.badge).toHaveBeenLastCalledWith(0);
    expect(notification.close).toHaveBeenCalled();
  },
);

it.each(["hasPendingApprovals"] as const)(
  "notifies once per %s request, not again as queued runs start behind it",
  async (flag) => {
    await using app = setup();
    app.start();
    const waiting = (turnId: string, pendingRequestId: string) =>
      shell({
        [flag]: true,
        pendingRequestId,
        latestTurn: { turnId, state: "running", completedAt: null },
      });
    state.shells.set("one", waiting("turn-1", "request-1"));
    state.shells.set("one", waiting("turn-2", "request-1"));
    await flushAlerts();
    state.shells.set("one", waiting("turn-2", "request-2"));
    const title =
      flag === "hasPendingApprovals"
        ? "Test thread asks for permission"
        : "Test thread has a question";
    await flushAlerts();
    expect(TestNotification.sent).toHaveLength(2);
    expect(TestNotification.sent.map(({ title }) => title)).toEqual([title, title]);
  },
);

it("presents a single completion when a connected monitor finishes its run with a final wake", async () => {
  await using app = setup();
  state.mode = "notifications-and-sound";
  app.start();
  const watching = (
    turnId: string,
    turnState: string,
    completedAt: string | null,
    latestRunBackgroundWake: boolean,
    pendingBackgroundTasks: ReadonlyArray<{ taskId: string; kind: "monitor" }>,
  ) => ({
    status: "live",
    snapshot: Option.some({
      threads: [
        {
          ...toV2ThreadShell({
            ...thread,
            latestTurn: { turnId, state: turnState, completedAt },
          }),
          latestRunBackgroundWake,
          pendingBackgroundTasks,
        },
      ],
    }),
  });
  const monitor = [{ taskId: "watch", kind: "monitor" as const }];
  const titles = () => TestNotification.sent.map(({ title }) => title);
  state.shells.set(
    "one",
    watching("turn", "completed", "2026-09-13T07:00:01.000Z", false, monitor),
  );
  await flushAlerts();
  expect(TestNotification.sent).toHaveLength(1);
  expect(titles()).toEqual(["Test thread completed"]);

  state.shells.set("one", watching("wake", "running", null, true, monitor));
  state.shells.set("one", watching("wake", "completed", "2026-09-13T07:00:09.000Z", true, monitor));
  expect(titles()).toEqual(["Test thread completed"]);

  // The adapter drains the roster before the final wake starts.
  state.shells.set("one", watching("wake", "completed", "2026-09-13T07:00:09.000Z", true, []));
  expect(titles()).toEqual(["Test thread completed"]);

  state.shells.set("one", watching("final", "running", null, false, []));
  vi.advanceTimersByTime(RELEASED_COMPLETION_GRACE_MS);
  state.shells.set("one", watching("final", "completed", "2026-09-13T07:00:11.000Z", false, []));
  await flushAlerts();
  expect(TestNotification.sent).toHaveLength(2);
  expect(titles()).toEqual(["Test thread completed", "Test thread completed"]);
  expect(state.sound).toHaveBeenCalledTimes(2);
});

it.each(["hasPendingApprovals", "hasPendingUserInput"] as const)(
  "notifies for offline completion and %s once across reconnects",
  async (flag) => {
    await using app = setup();
    const asking = { id: "asking", hasPendingApprovals: true };
    const offline = { id: "offline", [flag]: true };
    const done = {
      id: "done",
      latestTurn: {
        turnId: "done-turn",
        state: "completed",
        completedAt: "2026-09-13T07:00:00.000Z",
      },
    };
    state.shells.set("one", shell({ id: "working" }, { id: "asking" }, { id: "offline" }, done));
    app.start();
    state.shells.set("one", shell({ id: "working" }, asking, { id: "offline" }, done));
    state.shells.set("one", {
      ...shell({ id: "working" }, asking, { id: "offline" }, done),
      status: "cached",
    });

    const completed = {
      id: "working",
      latestTurn: { turnId: "turn", state: "completed", completedAt: "2026-09-13T07:05:00.000Z" },
    };
    state.shells.set("one", {
      ...shell(completed, asking, offline, done),
      status: "synchronizing",
    });
    state.shells.set("one", shell(completed, asking, offline, done));

    await flushAlerts();
    expect(TestNotification.sent.map(({ title }) => title)).toEqual([
      "Test thread completed",
      "2 chats have updates",
    ]);
    state.shells.set("one", { ...shell(completed, asking, offline, done), status: "cached" });
    state.shells.set("one", shell(completed, asking, offline, done));
    await flushAlerts();
    expect(TestNotification.sent).toHaveLength(2);
  },
);

it("closes a completion notification once the thread is read on another client", async () => {
  await using app = setup();
  app.start();
  const completedAt = "2026-09-13T07:05:00.000Z";
  const completed = (lastVisitedAt: string | null) => ({
    status: "live",
    snapshot: Option.some({
      threads: [
        {
          ...toV2ThreadShell({
            ...thread,
            latestTurn: { turnId: "turn", state: "completed", completedAt },
          }),
          lastVisitedAt: lastVisitedAt === null ? null : DateTime.makeUnsafe(lastVisitedAt),
        },
      ],
    }),
  });
  state.shells.set("one", completed(null));
  await flushAlerts();
  expect(TestNotification.sent).toHaveLength(1);
  const notification = TestNotification.sent[0]!;
  expect(notification.title).toBe("Test thread completed");
  expect(state.badge).toHaveBeenLastCalledWith(1);

  state.shells.set("one", completed("2026-09-13T07:06:00.000Z"));
  expect(notification.close).toHaveBeenCalled();
  expect(state.badge).toHaveBeenLastCalledWith(0);
});

it("stays quiet for finished turns but still alerts approvals when only notifying on need", async () => {
  await using app = setup();
  state.mode = "notifications-and-sound";
  state.onlyWhenNeeded = true;
  app.start();
  state.shells.set(
    "one",
    shell({
      latestTurn: { turnId: "turn", state: "completed", completedAt: "2026-09-13T07:05:00.000Z" },
    }),
  );
  state.shells.set("two", shell({ hasPendingApprovals: true }));
  await flushAlerts();
  expect(TestNotification.sent).toHaveLength(1);
  expect(TestNotification.sent[0]?.title).toBe("Test thread asks for permission");
  expect(state.sound).toHaveBeenCalledTimes(1);
  expect(state.sound).toHaveBeenCalledWith("input", expect.any(Function));
});

it("counts unanswered requests on macOS when focused and withdraws resolved alerts", async () => {
  await using app = setup();
  const setAttentionCount = vi.fn(async (_count: number) => {});
  using _bridge = stubGlobal("desktopBridge", {
    getClientPlatform: () => "darwin",
    setAttentionCount,
    revealWindow: async () => {},
  });
  app.start();
  state.shells.set("one", shell({ hasPendingApprovals: true }));
  await flushAlerts();
  expect(setAttentionCount).toHaveBeenLastCalledWith(1);
  const notification = TestNotification.sent[0]!;
  window.dispatchEvent(new Event("focus"));
  expect(setAttentionCount).toHaveBeenLastCalledWith(1);
  expect(notification.close).not.toHaveBeenCalled();
  state.shells.set(
    "two",
    shell({
      latestTurn: { turnId: "turn", state: "completed", completedAt: "2026-09-13T07:05:00.000Z" },
    }),
  );
  await flushAlerts();
  expect(setAttentionCount).toHaveBeenLastCalledWith(1);
  state.shells.set("one", shell());
  expect(notification.close).toHaveBeenCalledOnce();
  expect(setAttentionCount).toHaveBeenLastCalledWith(0);
});

it("counts existing questions after startup and removes a disconnected environment", async () => {
  await using app = setup();
  const setAttentionCount = vi.fn(async (_count: number) => {});
  using _bridge = stubGlobal("desktopBridge", {
    getClientPlatform: () => "darwin",
    setAttentionCount,
  });
  state.shells.set("one", shell({ hasPendingUserInput: true }));
  state.shells.set("two", shell({ hasPendingApprovals: true }));
  app.start();
  expect(setAttentionCount).toHaveBeenLastCalledWith(2);
  app.setEnvironmentIds(["one"]);
  expect(setAttentionCount).toHaveBeenLastCalledWith(1);
  state.shells.set("one", shell());
  expect(setAttentionCount).toHaveBeenLastCalledWith(0);
});

it("opens the main window from a notification or raises the window already showing its chat", async () => {
  await using app = setup();
  const revealWindow = vi.fn(async () => {});
  const revealThreadPopout = vi.fn(async () => {});
  using _bridge = stubGlobal("desktopBridge", {
    getClientPlatform: () => "darwin",
    revealWindow,
    revealThreadPopout,
  });
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const child = frame.contentDocument!;
  const chat = child.createElement("div");
  chat.dataset.chatThreadKey = "one:thread";
  const prompt = child.createElement("button");
  prompt.dataset.pendingUserInputToggle = "expanded";
  prompt.textContent = "Question";
  chat.append(prompt);
  child.body.append(chat);
  const popout = {
    key: "one:thread",
    name: "notification-test-window",
    window: frame.contentWindow!,
  } as ThreadPopout;
  using _popout = {
    [Symbol.dispose]: () => {
      useThreadPopoutStore.setState({ popouts: [] });
      frame.remove();
    },
  };

  app.start();
  state.shells.set("one", shell({ hasPendingUserInput: true }));
  await flushAlerts();
  TestNotification.sent.at(-1)!.dispatchEvent(new Event("click"));
  expect(revealWindow).toHaveBeenCalledOnce();
  expect(state.navigate).toHaveBeenCalledOnce();

  state.shells.set("one", shell());
  state.shells.set("one", shell({ hasPendingUserInput: true, pendingRequestId: "request-2" }));
  await flushAlerts();
  useThreadPopoutStore.setState({ popouts: [popout] });
  TestNotification.sent.at(-1)!.dispatchEvent(new Event("click"));
  expect(revealThreadPopout).toHaveBeenCalledWith(popout.name);
  expect(state.navigate).toHaveBeenCalledOnce();
  expect(child.activeElement).toBe(prompt);
});

it("withdraws an answered request and keeps the rest of a grouped alert visible", async () => {
  await using app = setup();
  app.start();
  state.shells.set("one", shell({ hasPendingApprovals: true }));
  state.shells.set("two", shell({ hasPendingApprovals: true }));
  await flushAlerts();
  expect(TestNotification.sent).toHaveLength(1);
  const grouped = TestNotification.sent[0]!;
  state.shells.set("one", shell());
  expect(grouped.close).toHaveBeenCalledOnce();
  expect(TestNotification.sent).toHaveLength(2);
  const remaining = TestNotification.sent[1]!;
  expect(remaining.options.silent).toBe(true);
  remaining.dispatchEvent(new Event("click"));
  expect(state.navigate).toHaveBeenLastCalledWith({
    to: "/$environmentId/$threadId",
    params: { environmentId: "two", threadId: "thread" },
  });
});

it.each([
  {
    detail: "git status",
    command: { text: "git status", cwd: "/repo" },
    complete: true,
    actionable: true,
    changed: false,
  },
  {
    detail: "git status\ncwd /tmp",
    command: { text: "git status\ncwd /tmp", cwd: "/repo" },
    complete: true,
    actionable: false,
    changed: false,
  },
  {
    detail: "git status",
    command: { text: "git status", cwd: "/repo" },
    complete: true,
    actionable: true,
    changed: true,
    singleComputer: true,
  },
  { detail: "echo " + "a".repeat(100_001), complete: true, actionable: false, changed: false },
  {
    detail: "git status",
    command: { text: "git status" },
    complete: true,
    actionable: false,
    changed: false,
  },
  { detail: "Run command", complete: false, actionable: false, changed: false },
])(
  "offers native approval only when the whole command fits",
  async ({ detail, command, complete, actionable, changed, singleComputer }) => {
    await using app = setup();
    if (singleComputer) app.setEnvironmentIds(["one"]);
    let respond: (value: "accept") => void = () => {};
    const showApprovalNotification = vi.fn(
      () =>
        new Promise<"accept">((resolve) => {
          respond = resolve;
        }),
    );
    const closeApprovalNotification = vi.fn(async () => {});
    using _bridge = stubGlobal("desktopBridge", {
      getClientPlatform: () => "linux",
      showApprovalNotification,
      closeApprovalNotification,
      setAttentionCount: vi.fn(async () => {}),
    });
    const id = RuntimeRequestId.make("request-1");
    state.approval = {
      requestId: id,
      requestKind: "command",
      createdAt: "2026-09-13T07:00:00.000Z",
      detail,
      ...(command ? { command } : {}),
      ...(complete && !command ? { completeCommand: true } : {}),
      responseCapability: "live",
    };
    app.start();
    state.shells.set("one", shell({ title: "Release chat", hasPendingApprovals: true }));
    await flushAlerts();
    if (actionable) {
      expect(showApprovalNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          title: singleComputer
            ? "Release chat asks for permission"
            : "Release chat asks for permission · Work computer",
          body: "git status",
          project: "project",
          directory: "/repo",
          approveLabel: "Approve",
          denyLabel: "Deny",
        }),
      );
      if (changed) {
        state.approval = { ...state.approval, detail: "pwd" };
        registry.refresh(approvalAtom);
        expect(closeApprovalNotification).toHaveBeenCalledOnce();
        respond("accept");
        await Promise.resolve();
        expect(state.respond).not.toHaveBeenCalled();
        return;
      }
      respond("accept");
      await vi.waitFor(() =>
        expect(state.respond).toHaveBeenCalledWith({
          environmentId: "one",
          input: { threadId: "thread", requestId: id, decision: "accept" },
        }),
      );
    } else {
      expect(showApprovalNotification).not.toHaveBeenCalled();
      expect(TestNotification.sent).toHaveLength(1);
    }
  },
);

it("keeps the remaining in-app alert after another group member is answered", async () => {
  await using app = setup();
  state.inApp = true;
  focused = true;
  state.toast.mockReturnValueOnce("group").mockReturnValueOnce("remaining");
  app.start();
  state.shells.set("one", shell({ hasPendingApprovals: true }));
  state.shells.set("two", shell({ hasPendingApprovals: true }));
  await flushAlerts();
  expect(state.toast).toHaveBeenCalledTimes(1);
  state.shells.set("one", shell());
  expect(state.closeToast).toHaveBeenCalledWith("group");
  expect(state.toast).toHaveBeenCalledTimes(2);
  state.toast.mock.lastCall?.[0].actionProps.onClick();
  expect(state.navigate).toHaveBeenLastCalledWith({
    to: "/$environmentId/$threadId",
    params: { environmentId: "two", threadId: "thread" },
  });
});

it("suppresses the banner and sound while looking at the requesting chat", async () => {
  await using app = setup();
  state.mode = "notifications-and-sound";
  app.start();
  focused = true;
  app.openThread("one", "thread");
  state.shells.set("one", shell({ hasPendingApprovals: true }));
  await flushAlerts();
  expect(TestNotification.sent).toHaveLength(0);
  expect(state.sound).not.toHaveBeenCalled();
});

it("gives each Windows notification for a thread its own tag and closes the previous one", async () => {
  await using app = setup();
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
  app.start();
  const waiting = (pendingRequestId: string) =>
    shell({ hasPendingApprovals: true, pendingRequestId });
  state.shells.set("one", waiting("request-1"));
  await flushAlerts();
  state.shells.set("one", waiting("request-2"));
  await flushAlerts();
  expect(TestNotification.sent).toHaveLength(2);
  const [first, second] = TestNotification.sent;
  expect(second!.tag).not.toBe(first!.tag);
  expect(first!.close).toHaveBeenCalled();
  expect(state.badge).toHaveBeenLastCalledWith(1);
  second!.dispatchEvent(new Event("click"));
  expect(state.navigate).toHaveBeenCalledWith({
    to: "/$environmentId/$threadId",
    params: { environmentId: EnvironmentId.make("one"), threadId: "thread" },
  });
});

it("follows this tab's project filter without replaying suppressed alerts", async () => {
  await using app = setup();
  app.start();
  const completed = (turnId: string, completedAt: string) =>
    shell({ latestTurn: { turnId, state: "completed", completedAt } });
  const titles = () => TestNotification.sent.map(({ title }) => title);

  useUiStateStore.setState({ sidebarProjectScopeKeys: ["one:/repo/other"] });
  state.shells.set("one", completed("turn", "2026-09-13T07:00:01.000Z"));
  expect(titles()).toEqual([]);
  expect(state.sound).not.toHaveBeenCalled();

  useUiStateStore.setState({ sidebarProjectScopeKeys: [] });
  expect(titles()).toEqual([]);

  state.shells.set(
    "one",
    shell({ latestTurn: { turnId: "next", state: "running", completedAt: null } }),
  );
  state.shells.set("one", completed("next", "2026-09-13T07:00:05.000Z"));
  await flushAlerts();
  expect(TestNotification.sent).toHaveLength(1);
  expect(titles()).toEqual(["Test thread completed"]);

  useUiStateStore.setState({ sidebarProjectScopeKeys: ["one:/repo/other"] });
  expect(TestNotification.sent[0]!.close).toHaveBeenCalled();
  expect(state.badge).toHaveBeenLastCalledWith(0);
});

it("notifies like the sidebar when the filtered project has not loaded", async () => {
  await using app = setup();
  useUiStateStore.setState({ sidebarProjectScopeKeys: ["offline:/repo/elsewhere"] });
  app.start();
  state.shells.set(
    "one",
    shell({
      latestTurn: { turnId: "turn", state: "completed", completedAt: "2026-09-13T07:00:01.000Z" },
    }),
  );
  await flushAlerts();
  expect(TestNotification.sent).toHaveLength(1);
  expect(TestNotification.sent.map(({ title }) => title)).toEqual(["Test thread completed"]);
});

const sideChat = (latestTurn: (typeof thread)["latestTurn"], hasPendingApprovals = false) => ({
  status: "live",
  snapshot: Option.some({
    threads: [
      toV2ThreadShell({ ...thread, id: "parent" }),
      {
        ...toV2ThreadShell({
          ...thread,
          id: "side-chat",
          title: "Side question",
          latestTurn,
          hasPendingApprovals,
        }),
        lineage: {
          rootThreadId: "parent",
          parentThreadId: "parent",
          relationshipToParent: "fork",
          sideChat: true,
        },
      },
    ],
  }),
});

it("notifies when a side chat finishes", async () => {
  await using app = setup();
  state.shells.set("one", sideChat(thread.latestTurn));
  app.start();
  // Its requests notify through the parent, so only the result is its own.
  state.shells.set("one", sideChat(thread.latestTurn, true));
  state.shells.set(
    "one",
    sideChat({ turnId: "turn", state: "completed", completedAt: "2026-09-13T07:00:01.000Z" }),
  );
  await flushAlerts();
  expect(TestNotification.sent).toHaveLength(1);
  expect(TestNotification.sent[0]?.title).toBe("Side question completed");
  TestNotification.sent[0]!.dispatchEvent(new Event("click"));
  expect(state.navigate).toHaveBeenCalledWith({
    to: "/$environmentId/$threadId",
    params: { environmentId: EnvironmentId.make("one"), threadId: "parent" },
  });
});

it.each([
  ["completed", "Side question completed"],
  ["error", "Side question failed"],
])("notifies once when a finished side chat's follow-up is %s offline", async (result, title) => {
  await using app = setup();
  const firstTurn = { turnId: "first", state: result, completedAt: "2026-09-13T07:00:01.000Z" };
  const first = sideChat(firstTurn);
  const followUp = sideChat({
    turnId: "follow-up",
    state: result,
    completedAt: "2026-09-13T07:05:00.000Z",
  });
  state.shells.set("one", sideChat(firstTurn, true));
  app.start();
  // Closing a request that hid the first result must not announce it.
  state.shells.set("one", first);
  state.shells.set("one", { ...first, status: "cached" });
  await flushAlerts();
  expect(TestNotification.sent).toHaveLength(0);
  state.shells.set("one", followUp);
  await flushAlerts();
  expect(TestNotification.sent).toHaveLength(1);
  state.shells.set("one", { ...followUp, status: "cached" });
  state.shells.set("one", followUp);
  await flushAlerts();
  expect(TestNotification.sent.map((sent) => sent.title)).toEqual([title]);
});

it.each(["macOS notification", "toast"])(
  "closes a side chat's %s when its parent opens with it in the panel",
  async (surface) => {
    await using app = setup();
    using _bridge = stubGlobal("desktopBridge", {
      getClientPlatform: () => "darwin",
      onNotificationBadgeClear: () => () => {},
      revealWindow: async () => {},
    });
    const parentRef = {
      environmentId: EnvironmentId.make("one"),
      threadId: ThreadId.make("parent"),
    };
    useRightPanelStore.getState().openThread(parentRef, ThreadId.make("side-chat"));
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() => useRightPanelStore.getState().removeThread(parentRef));
    state.inApp = true;
    focused = surface === "toast";
    state.toast.mockReturnValue("side-chat-toast");
    state.shells.set("one", sideChat(thread.latestTurn));
    app.start();
    app.openThread("one", "elsewhere");
    state.shells.set(
      "one",
      sideChat({ turnId: "turn", state: "completed", completedAt: "2026-09-13T07:00:01.000Z" }),
    );
    const sent = () => (surface === "toast" ? state.toast.mock.calls : TestNotification.sent);
    await flushAlerts();
    expect(sent()).toHaveLength(1);

    focused = true;
    window.dispatchEvent(new Event("focus"));
    app.openThread("one", "parent");
    if (surface === "toast") expect(state.closeToast).toHaveBeenCalledWith("side-chat-toast");
    else expect(TestNotification.sent[0]!.close).toHaveBeenCalledOnce();
  },
);

it("alerts once per worker request while another worker is already waiting", async () => {
  await using app = setup();
  app.start();
  const workerA = { id: "worker-a", parentThreadId: "thread", pendingRequestId: "a" };
  const workerB = { id: "worker-b", parentThreadId: "thread", pendingRequestId: "b" };
  state.shells.set("one", shell({}, workerA, workerB));
  const requests = (a: boolean, b: boolean) =>
    shell({}, { ...workerA, hasPendingApprovals: a }, { ...workerB, hasPendingApprovals: b });
  state.shells.set("one", requests(true, false));
  await flushAlerts();
  expect(TestNotification.sent).toHaveLength(1);
  state.shells.set("one", requests(true, true));
  await flushAlerts();
  expect(TestNotification.sent).toHaveLength(2);
  state.shells.set("one", requests(false, true));
  await flushAlerts();
  state.shells.set("one", requests(true, true));
  await flushAlerts();
  expect(TestNotification.sent).toHaveLength(2);
});

it("keeps a nested side chat approval and its worker's own input distinct", async () => {
  await using app = setup();
  app.start();
  const worker = { id: "worker", parentThreadId: "thread", pendingRequestId: "input" };
  state.shells.set("one", shell({}, worker));
  registry.set(
    noRequestsAtom,
    new Map([
      [
        "worker",
        { request: "approval", ask: { title: "Tests", kind: "command", summary: "cat ~/notes" } },
      ],
    ]),
  );
  await flushAlerts();
  // It can show on a lock screen: the kind, never the command.
  expect(TestNotification.sent[0]?.options?.body).toContain("Tests · Wants to run a command");
  expect(TestNotification.sent[0]?.options?.body).not.toContain("notes");
  expect(TestNotification.sent.map(({ title }) => title)).toEqual([
    "Test thread asks for permission",
  ]);
  state.shells.set("one", shell({}, { ...worker, hasPendingUserInput: true }));
  await flushAlerts();
  expect(TestNotification.sent.map(({ title }) => title)).toEqual([
    "Test thread asks for permission",
    "Test thread has a question",
  ]);
});

it("says on which computer a worker needs an approval, and opens its card beside the chat", async () => {
  await using app = setup();
  app.start();
  const asksThere = { environmentId: "mini", threadId: "worker", label: "Mac mini" };
  state.shells.set("one", {
    status: "live",
    snapshot: Option.some({
      threads: [
        {
          ...toV2ThreadShell(thread),
          pendingBackgroundTasks: [
            { taskId: "task", kind: "subagent", needsUserAction: true, asksThere },
          ],
        },
      ],
    }),
  });
  await flushAlerts();
  expect(TestNotification.sent.map(({ title }) => title)).toEqual([
    "Needs your approval on Mac mini",
  ]);
  expect(TestNotification.sent[0]?.options.body).toContain("Test thread");
  TestNotification.sent[0]!.dispatchEvent(new Event("click"));
  const ref = { environmentId: EnvironmentId.make("one"), threadId: ThreadId.make("thread") };
  expect(
    selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, ref),
  ).toMatchObject({ kind: "linked-thread", ...asksThere, viaEnvironmentId: "one" });
});

it("hides private details in a banner, and asks in the app about a command it must hide", async () => {
  await using app = setup();
  app.setEnvironmentIds(["one"]);
  const showApprovalNotification = vi.fn(async () => "closed" as const);
  using _bridge = stubGlobal("desktopBridge", {
    getClientPlatform: () => "linux",
    showApprovalNotification,
    closeApprovalNotification: vi.fn(async () => {}),
    setAttentionCount: vi.fn(async () => {}),
  });
  state.broadcast = true;
  state.approval = {
    requestId: RuntimeRequestId.make("request-1"),
    requestKind: "command",
    createdAt: "2026-09-13T07:00:00.000Z",
    detail: "curl https://kim:abc@example.org",
    command: { text: "curl https://kim:abc@example.org", cwd: "/repo" },
    responseCapability: "live",
  };
  app.start();
  state.shells.set("one", shell({ title: "Mail kim@example.org", hasPendingApprovals: true }));
  await flushAlerts();
  expect(showApprovalNotification).not.toHaveBeenCalled();
  expect(TestNotification.sent).toHaveLength(1);
  const [banner] = TestNotification.sent;
  expect(banner?.title).toBe("Mail ••• asks for permission");
  expect(banner?.options.body ?? "").not.toMatch(/kim/);
});
