import { useThreadPopoutStore, type ThreadPopout } from "../../threadPopoutStore";
import { openAttentionTerminal } from "../../lib/openAttention";
import { WORKSPACE_MUTED_KEY, workspaceTargetKey } from "../../workspace/workspaceTabPreferences";
import { scopeProjectRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { workspaceLayoutStore } from "../../workspaceLayoutStore";
import {
  findWorkspaceTab,
  closeWorkspaceTab,
  openWorkspaceTerminalTab,
  openWorkspaceTab,
  setWorkspaceSecondPane,
  updateWorkspaceTab,
} from "../../workspace/workspaceLayout";
import "../../index.css";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { nativeTerminalId, type TerminalSummary } from "@t3tools/contracts/terminal";
import type { AnyRouter } from "@tanstack/react-router";
import * as Option from "effect/Option";
import { environmentShell } from "../../state/shell";
import { environmentThreadShells } from "../../state/threads";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import {
  __resetClientSettingsPersistenceForTests,
  __setClientSettingsForTests,
} from "../../hooks/useSettings";
import { useTerminalUiStateStore } from "../../terminalUiStateStore";
import { ToastProvider } from "../ui/toast";
import { startTerminalNotifications } from "./terminalNotifications";

const environmentId = EnvironmentId.make("env");

const summary = (finishedCommand?: TerminalSummary["finishedCommand"]): TerminalSummary => ({
  threadId: "thread",
  terminalId: "term-1",
  cwd: "/repo",
  worktreePath: null,
  status: "running",
  pid: 1,
  exitCode: null,
  exitSignal: null,
  hasRunningSubprocess: false,
  label: "Terminal 1",
  updatedAt: "2026-11-15T00:00:00.000Z",
  ...(finishedCommand ? { finishedCommand } : {}),
});

/** Hands the environment list to the first subscriber and keeps the metadata listener. */
function setup(windowLayout: typeof DEFAULT_CLIENT_SETTINGS.windowLayout = "classic") {
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    windowLayout,
    inAppNotificationsEnabled: true,
  });
  let emit = (_terminals: ReadonlyArray<TerminalSummary>) => {};
  let subscribed = 0;
  const registry = {
    get: (atom: unknown) => {
      if (atom === environmentShell.stateValueAtom(environmentId))
        return { snapshot: Option.none() };
      if (atom === environmentThreadShells.hiddenThreadKeysAtom) return new Set();
      return [];
    },
    subscribe: (_atom: unknown, listener: (value: unknown) => void) => {
      subscribed += 1;
      if (subscribed === 1) listener([environmentId]);
      else emit = (terminals) => listener(AsyncResult.success(terminals));
      return () => {};
    },
  } as unknown as AtomRegistry.AtomRegistry;
  const navigate = vi.fn(async () => {});
  const stop = startTerminalNotifications(registry, { navigate } as unknown as AnyRouter);
  return {
    emit: (terminals: ReadonlyArray<TerminalSummary>) => emit(terminals),
    navigate,
    [Symbol.dispose]: () => {
      stop();
      __resetClientSettingsPersistenceForTests();
    },
  };
}

it("hides private details in a banner", async () => {
  const sent: Array<{ title: string; body: string | undefined }> = [];
  class Banner extends EventTarget {
    static permission = "granted";
    constructor(title: string, options?: NotificationOptions) {
      super();
      sent.push({ title, body: options?.body });
    }
  }
  vi.stubGlobal("Notification", Banner);
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
  using terminals = setup();
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    inAppNotificationsEnabled: false,
    broadcastMode: true,
  });
  terminals.emit([summary()]);
  terminals.emit([
    summary({
      text: "login --password=CorrectHorse",
      exitCode: 1,
      durationMs: 75_000,
      finishedAt: 5,
    }),
  ]);
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  expect(sent[0]?.body).toBe("login ••• · 1m 15s");
  expect(JSON.stringify(sent)).not.toContain("CorrectHorse");
});

it("tells of a failed long command and opens its terminal", async () => {
  using terminals = setup();
  await using _screen = await render(<ToastProvider>{null}</ToastProvider>);
  window.focus();
  terminals.emit([summary()]);
  terminals.emit([summary({ text: "npm test", exitCode: 1, durationMs: 75_000, finishedAt: 5 })]);

  await expect.element(page.getByText("Terminal 1 failed", { exact: true })).toBeVisible();
  await expect.element(page.getByText("npm test · 1m 15s", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Open terminal" }).click();
  await vi.waitFor(() =>
    expect(
      Object.values(useTerminalUiStateStore.getState().terminalUiStateByThreadKey),
    ).toContainEqual(expect.objectContaining({ terminalOpen: true, activeTerminalId: "term-1" })),
  );
  expect(terminals.navigate).toHaveBeenCalledWith(
    expect.objectContaining({ params: { environmentId, threadId: "thread" } }),
  );
});

it("tells that a program needs the person, with the program's text as plain text", async () => {
  using terminals = setup();
  await using _screen = await render(<ToastProvider>{null}</ToastProvider>);
  window.focus();
  const programStatus = {
    state: "blocked",
    kind: "permission",
    progress: null,
    message: null,
  } as const;
  terminals.emit([summary()]);
  terminals.emit([
    {
      ...summary(),
      programStatus,
      notice: { kind: "blocked", title: null, text: "Run <b>make</b>?", at: 5 },
    },
  ]);

  await expect
    .element(page.getByText("Terminal 1 asks for permission", { exact: true }))
    .toBeVisible();
  await expect.element(page.getByText("Run <b>make</b>?", { exact: true })).toBeVisible();
});

it("reopens a closed native Claude tab from its question notification", async () => {
  using terminals = setup("tabs");
  const project = scopeProjectRef(environmentId, ProjectId.make("project"));
  const ref = { environmentId, threadId: ThreadId.make("native-question") };
  const draftId = DraftId.make("native-question-draft");
  const terminalId = nativeTerminalId("claude", "00000000-0000-4000-8000-000000000001");
  workspaceLayoutStore.getState().initialize([]);
  const before = workspaceLayoutStore.getState().layout;
  using _restore = {
    [Symbol.dispose]: () => {
      workspaceLayoutStore.getState().updateLayout(() => before);
      useComposerDraftStore.getState().clearDraftThread(draftId);
    },
  };
  useComposerDraftStore
    .getState()
    .setLogicalProjectDraftThreadId(`terminal:${draftId}`, project, draftId, {
      threadId: ref.threadId,
      branch: null,
      worktreePath: null,
      envMode: "local",
      workspaceExplicit: true,
    });
  workspaceLayoutStore
    .getState()
    .updateLayout((layout) =>
      closeWorkspaceTab(
        openWorkspaceTerminalTab(layout, project, ref, terminalId, draftId),
        project,
        scopedThreadKey(ref),
      ),
    );
  expect(workspaceLayoutStore.getState().layout.closedTab?.tab.terminalTabId).toBe(terminalId);
  const native = { ...summary(), threadId: ref.threadId, terminalId, label: "Claude Code" };
  await using _screen = await render(<ToastProvider>{null}</ToastProvider>);
  window.focus();
  terminals.emit([native]);
  terminals.emit([
    {
      ...native,
      programStatus: { state: "blocked", kind: "question", message: "Which test?", progress: null },
      notice: { kind: "blocked", title: null, text: "Which test?", at: 5 },
    },
  ]);
  await expect.element(page.getByText("Claude Code has a question", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Open terminal" }).click();
  await vi.waitFor(() =>
    expect(terminals.navigate).toHaveBeenCalledWith({
      to: "/draft/$draftId",
      params: { draftId },
    }),
  );
  expect(
    findWorkspaceTab(workspaceLayoutStore.getState().layout, project, scopedThreadKey(ref))
      ?.terminalTabId,
  ).toBe(terminalId);
});

it("opens a terminal in another project's zoomed workspace pane", async () => {
  using terminals = setup("tabs");
  const thread = { environmentId, threadId: ThreadId.make("other-project-thread") };
  const project = scopeProjectRef(environmentId, ProjectId.make("other-project"));
  const store = workspaceLayoutStore.getState();
  store.initialize([]);
  store.updateLayout((layout) =>
    updateWorkspaceTab(
      openWorkspaceTab(layout, project, thread),
      project,
      scopedThreadKey(thread),
      (tab) => ({
        ...setWorkspaceSecondPane(tab, { kind: "terminal", thread, terminalId: "term-1" }),
        focusedPane: "chat",
        zoomed: true,
      }),
    ),
  );
  try {
    const router = { navigate: terminals.navigate } as unknown as AnyRouter;
    expect(await openAttentionTerminal(router, thread, "term-1", project.projectId)).toBe(true);
    expect(terminals.navigate).toHaveBeenCalledWith(expect.objectContaining({ params: thread }));
    expect(
      findWorkspaceTab(workspaceLayoutStore.getState().layout, project, scopedThreadKey(thread)),
    ).toMatchObject({ focusedPane: "beside", zoomed: true });
  } finally {
    store.updateLayout((layout) => closeWorkspaceTab(layout, project, scopedThreadKey(thread)));
  }
});

it("opens the thread without creating a terminal that ended while navigating", async () => {
  using _terminals = setup();
  const thread = { environmentId, threadId: ThreadId.make("ended-during-navigation") };
  let available = true;
  const navigate = async () => {
    available = false;
  };
  const router = { navigate } as unknown as AnyRouter;
  expect(await openAttentionTerminal(router, thread, "term-1", undefined, () => available)).toBe(
    false,
  );
  expect(
    useTerminalUiStateStore.getState().terminalUiStateByThreadKey[scopedThreadKey(thread)],
  ).toBeUndefined();
});

it("suppresses a muted chat's terminal alert and still alerts for another terminal", async () => {
  using terminals = setup();
  await using _screen = await render(<ToastProvider>{null}</ToastProvider>);
  const thread = { environmentId, threadId: ThreadId.make("thread") };
  const original = window.localStorage.getItem(WORKSPACE_MUTED_KEY);
  window.localStorage.setItem(WORKSPACE_MUTED_KEY, JSON.stringify([workspaceTargetKey(thread)]));
  try {
    window.focus();
    const other = { ...summary(), threadId: "other-thread", label: "Other terminal" };
    terminals.emit([summary(), other]);
    const failure = { text: "npm test", exitCode: 1, durationMs: 75_000, finishedAt: 5 };
    terminals.emit([summary(failure), { ...other, finishedCommand: failure }]);
    await expect.element(page.getByText("Other terminal failed", { exact: true })).toBeVisible();
    await expect
      .element(page.getByText("Terminal 1 failed", { exact: true }))
      .not.toBeInTheDocument();
  } finally {
    if (original === null) window.localStorage.removeItem(WORKSPACE_MUTED_KEY);
    else window.localStorage.setItem(WORKSPACE_MUTED_KEY, original);
  }
});

it("uses the drawer of a popped-out thread without navigating the main window", async () => {
  using terminals = setup("tabs");
  const threadRef = { environmentId, threadId: ThreadId.make("popped-out") };
  const key = scopedThreadKey(threadRef);
  const { popouts } = useThreadPopoutStore.getState();
  const entry = { key, threadRef, name: "popped-out" } as ThreadPopout;
  useThreadPopoutStore.setState({ popouts: [...popouts, entry] });
  try {
    const router = { navigate: terminals.navigate } as unknown as AnyRouter;
    expect(
      await openAttentionTerminal(router, threadRef, "term-1", ProjectId.make("project")),
    ).toBe(true);
    expect(terminals.navigate).not.toHaveBeenCalled();
    expect(useTerminalUiStateStore.getState().terminalUiStateByThreadKey[key]).toMatchObject({
      terminalOpen: true,
      activeTerminalId: "term-1",
    });
  } finally {
    useThreadPopoutStore.setState({ popouts });
    useTerminalUiStateStore.getState().clearTerminalUiState(threadRef);
  }
});
