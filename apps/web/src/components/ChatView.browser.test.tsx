import { getRenderedAppearance, getThemeSnapshot, setAppearanceMode } from "../hooks/useTheme";
import { recordServerClock } from "@t3tools/client-runtime/clock";
import { DEFAULT_TERMINAL_ID, ThreadTerminalUnavailableError } from "@t3tools/contracts/terminal";
import type {
  TerminalAdoptNativeInput,
  TerminalAttachInput,
  TerminalOpenInput,
  TerminalSessionSnapshot,
  TerminalWriteInput,
} from "@t3tools/contracts/terminal";
import { layoutIssues } from "../../test/layoutIssues";
import { setChatDetail } from "../chatDetailStore";
import { isCommandPaletteOpen, openCommandPalette } from "../commandPaletteBus";
import { removePane } from "../panes/paneTree";
import {
  addWorkspacePalettePane,
  closeWorkspaceTab,
  openWorkspaceTab,
  openWorkspaceTerminalTab,
  EMPTY_WORKSPACE_LAYOUT,
  setWorkspaceSecondPane,
  updateWorkspaceTab,
  type WorkspacePaneKind,
} from "../workspace/workspaceLayout";
import {
  createWorkspaceLayoutStore,
  WORKSPACE_LAYOUT_STORAGE_KEY,
  workspaceLayoutStore,
} from "../workspaceLayoutStore";
import { focusTerminal, getTerminalFocusOwner } from "../lib/terminalFocus";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../terminalUiStateStore";
import {
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  BearerConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  PlanId,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WS_METHODS,
  outageRetryNotice,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ThreadLaunchInput,
} from "@t3tools/contracts/orchestrationV2";
import { FoxError, type FoxMapResult, type FoxReadyResult } from "@t3tools/contracts/fox";
import type { CodeGraphInput, CodeGraphResult } from "@t3tools/contracts/project";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { AppLook, ChatDetail, DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import {
  COMPOSER_CONTEXT_CLIPBOARD_MIME,
  decodeComposerContextFragment,
} from "@t3tools/shared/composerContextClipboard";
import {
  HTML_RENDER_SELECTION_SCRIPT,
  injectHtmlRenderBootstrap,
} from "@t3tools/shared/htmlRender";
import {
  compileResolvedKeybindingsConfig,
  DEFAULT_KEYBINDINGS,
  DEFAULT_RESOLVED_KEYBINDINGS,
} from "@t3tools/shared/keybindings";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { reviewEnvironment } from "../state/review";
import { vcsEnvironment } from "../state/vcs";
import { expect, it as baseTest, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

// The route loads ChatView lazily, and its first transform (React Compiler over ~4k lines)
// takes 6-11s; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
// The shared-panel test opens a PR detail and a side chat back to back.
// Transform the PR detail and its review guide before timing those opens.
import "~/components/pullRequest/PullRequestDetailPanel";
import "~/index.css";
import { deriveTimelineWorking } from "~/components/ChatView.logic";
import { environmentCatalog } from "~/connection/catalog";
import {
  __setClientSettingsForTests,
  getClientSettings,
  updateClientSettings,
} from "~/hooks/useSettings";
import { createLocalApi } from "~/localApi";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentThreadDetails, environmentThreadShells } from "~/state/threads";
import {
  composerFileNeedsReattach,
  DraftId,
  readComposerDraftPrompt,
  subscribeDraftThreadPromotion,
  useComposerDraftStore,
} from "~/composerDraftStore";
import { buildMessageContext } from "~/lib/composerContextRecords";
import {
  forgetVoiceRecording,
  readVoiceRecording,
  saveVoiceRecording,
} from "~/lib/voiceRecordingStore";
import { useFoxPanelStore } from "~/foxPanelStore";
import { useRightPanelStore } from "~/rightPanelStore";
import {
  addPreparingComposerImages,
  removePreparingComposerImages,
} from "~/components/chat/preparingComposerImages";
import { buildAskAboutPullRequestHandoff } from "~/components/pullRequest/pullRequestDetail.logic";
import { writeHandoffToComposer } from "~/components/pullRequest/usePullRequestActions";
import { openThreadPopout, threadPopoutWindow } from "~/threadPopoutStore";
import {
  pushTerminalMetadata,
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  dispatchedCommands,
  installFakeEnvironment,
  pushThreadEvent,
  pushActivityLines,
  publishLaunchedThread,
  rejectPendingCommand,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { openApp } from "../../test/openApp";
import { readPromptTarget } from "./prompts/promptTarget";
import { startMainAppLocationTracking } from "./sidebar/mainAppLocation";
import { THREAD_SIDEBAR_WIDTH_STORAGE_KEY } from "./threadSidebarWidth";
import { chooseAudioDestination } from "~/speech/voiceConsent";
import { trackPendingWorkspaceDefault } from "~/lib/draftWorkspaceDefaults";
import { act, fakeTimers, stubGlobal } from "../../test/render";

const it = baseTest.extend("resetWindow", { auto: true }, async () => {
  for (const key of [
    "chat_thread_sidebar_open",
    "terminal_chat_list_open",
    "terminal_chat_list_open_mobile",
    THREAD_SIDEBAR_WIDTH_STORAGE_KEY,
    WORKSPACE_LAYOUT_STORAGE_KEY,
  ]) {
    localStorage.removeItem(key);
  }
  workspaceLayoutStore.setState(workspaceLayoutStore.getInitialState());
  useRightPanelStore.persist.clearStorage();
  useRightPanelStore.setState(useRightPanelStore.getInitialState());
  await page.viewport(1400, 900);
});

const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  ),
  (char) => char.charCodeAt(0),
);

/** Accepts every attachment upload without sending its bytes, until disposed. */
function acceptAttachmentUploads(): Disposable {
  const mint = answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () =>
    Effect.succeed({ attachmentId: "upload-1", relativeUrl: "/upload", expiresAt: 0 }),
  );
  // Sending verifies each ready upload still exists on the server.
  const verify = answerRpc(WS_METHODS.assetsCreateUrl, () =>
    Effect.succeed({ relativeUrl: "/upload-1", expiresAt: 0 }),
  );
  const status = vi.spyOn(XMLHttpRequest.prototype, "status", "get").mockReturnValue(200);
  const send = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(function (
    this: XMLHttpRequest,
  ) {
    queueMicrotask(() => this.dispatchEvent(new ProgressEvent("load")));
  });
  return {
    [Symbol.dispose]: () => {
      send.mockRestore();
      status.mockRestore();
      mint[Symbol.dispose]();
      verify[Symbol.dispose]();
    },
  };
}

// One input event, where typing a key at a time takes seconds on a loaded CI runner.
const insertText = (text: string) => cdp().send("Input.insertText", { text });

/** Holds every call to `method` until `release`, then ends it with `end`, until disposed. */
class LaunchRefused extends Schema.TaggedError<LaunchRefused>()("LaunchRefused", {}) {}

function holdRpc<Input>(method: string, end: Effect.Effect<never, Error>) {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const calls: Input[] = [];
  const answer = answerRpc(method, (input: Input) => {
    calls.push(input);
    return Effect.promise(() => held).pipe(Effect.andThen(end));
  });
  return { calls, release, [Symbol.dispose]: () => answer[Symbol.dispose]() };
}

// The socket is the only fake layer.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

// Null runs the real compression; a test sets it to hold an image in preparation.
const compression = vi.hoisted(() => ({ gate: null as Promise<void> | null }));
vi.mock(import("~/lib/imageCompression"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    prepareImageForAttachment: async (...args) => {
      await compression.gate;
      return actual.prepareImageForAttachment(...args);
    },
  };
});

const dictation = vi.hoisted(() => ({ transcript: Promise.resolve("") }));
vi.mock(import("~/speech/browserVoiceInput"), async (original) => ({
  ...(await original()),
  createBrowserVoiceInputPlatform: () => ({
    recorder: {
      uri: "blob:dictation",
      prepareToRecordAsync: async () => {},
      record() {},
      stop: async () => {},
    },
    transcriber: {
      prepare: async () => ({ locale: "en", transcribe: () => dictation.transcript }),
    },
    cancelRecording() {},
    deleteRecording() {},
  }),
}));

it("a new draft does not load its reserved thread before the server lists it", async () => {
  using _environment = installFakeEnvironment([]);
  using fetchSpy = vi.spyOn(globalThis, "fetch");
  const draftId = DraftId.make("draft-27443");
  const threadId = ThreadId.make("thread-27443");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, { threadId });

  await using _app = await openApp(`/draft/${draftId}`);
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  // The shell snapshot has arrived once the sidebar lists the project, so the connection is up.
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

  const threadRequests = fetchSpy.mock.calls
    .map(([input]) => String(input instanceof Request ? input.url : input))
    .filter((url) => url.includes(`/api/orchestration/threads/${threadId}/`));
  // A 404 here marks the thread deleted, and the view never loads it once the send creates it.
  expect(threadRequests).toEqual([]);
});

it.each([false, true])(
  "keeps the first send working while the detail snapshot is delayed (early Stop: %s)",
  async (earlyStop) => {
    await page.viewport(earlyStop ? 390 : 1200, 900);
    using _environment = installFakeEnvironment([], {
      acceptCommands: true,
      settings: { defaultThreadEnvMode: "local" },
    });
    const draftId = DraftId.make(`draft-delayed-detail-${earlyStop}`);
    const thread = threadWithHistory(`thread-delayed-detail-${earlyStop}`, 0);
    const runId = RunId.make("run-delayed-detail");
    const requestedAt = DateTime.makeUnsafe("2026-12-28T08:00:00.000Z");
    vi.setSystemTime(DateTime.toDateUtc(DateTime.makeUnsafe("2026-12-28T08:00:12.000Z")));
    using _clock = { [Symbol.dispose]: () => vi.useRealTimers() };
    const launch = Promise.withResolvers<void>();
    using _detail = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribeThread, () => Stream.never);
    const respondToLaunch = vi.fn(() =>
      Effect.promise(() => launch.promise).pipe(
        Effect.map(() =>
          publishLaunchedThread({
            ...thread,
            shell: {
              status: "running",
              latestRunId: runId,
              activeRunId: runId,
              latestRunStartedAt: requestedAt,
            },
          }),
        ),
      ),
    );
    using _launch = answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, respondToLaunch);
    useComposerDraftStore
      .getState()
      .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
        threadId: thread.id,
        envMode: "local",
        workspaceExplicit: true,
      });

    using _promotion = {
      [Symbol.dispose]: subscribeDraftThreadPromotion({
        registry: appAtomRegistry,
        threadShellAtom: environmentThreadShells.quietThreadShellAtom,
        threadRefsAtom: environmentThreadShells.threadRefsAtom,
      }),
    };
    await using app = await openApp(`/draft/${draftId}`);
    const editor = page.getByTestId("composer-editor");
    await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
    await editor.click();
    await insertText("Work while detail loads");
    await userEvent.keyboard("{Enter}");
    const working = page.getByTestId("chat-live-activity");
    const stop = page.getByRole("button", { name: "Stop generation" });
    try {
      await expect.element(working).toBeVisible();
      await expect.element(stop).toBeEnabled();
      await vi.waitFor(() => expect(respondToLaunch).toHaveBeenCalledOnce());
      if (earlyStop) {
        await stop.click();
        expect(dispatchedCommands().some((command) => command.type === "thread.stop")).toBe(false);
      }
    } finally {
      launch.resolve();
    }
    await vi.waitFor(() =>
      expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${thread.id}`),
    );
    await expect.element(working).toBeVisible();
    if (earlyStop) {
      await expect
        .poll(() => dispatchedCommands().filter((command) => command.type === "thread.stop"))
        .toEqual([expect.objectContaining({ threadId: thread.id })]);
      return;
    }
    await expect.element(stop).toBeEnabled();
    await expect
      .poll(() =>
        pushActivityLines([
          {
            threadId: thread.id,
            kind: "command",
            text: "npm test",
            at: DateTime.formatIso(requestedAt),
          },
        ]),
      )
      .toBe(true);
    await expect.poll(() => working.element().textContent).toContain("Running npm test");
    for (const look of ["monospace", "terminal"] as const) {
      await act(async () => updateClientSettings({ look }));
      await expect.element(working).toBeVisible();
      await expect.element(stop).toBeEnabled();
    }
    const text = working.element().textContent;
    expect(text).toContain("12s");
    expect(text).toMatch(/esc to stop/i);
  },
);
function hostClockAhead(aheadMs: number): Disposable {
  recordServerClock(ENVIRONMENT_ID, {
    serverTimeMs: aheadMs,
    requestedAtMs: 0,
    receivedAtMs: 0,
  });
  return {
    [Symbol.dispose]: () =>
      recordServerClock(ENVIRONMENT_ID, {
        serverTimeMs: undefined,
        requestedAtMs: 0,
        receivedAtMs: 0,
      }),
  };
}

it("a first New folder copy send reaches launch while Git status is pending", async () => {
  using _environment = installFakeEnvironment([]);
  using _refs = answerRpc(WS_METHODS.vcsListRefs, () =>
    Effect.succeed({
      refs: [],
      isRepo: true,
      hasPrimaryRemote: false,
      nextCursor: null,
      totalCount: 0,
    }),
  );
  using _layoutCommands = answerRpc(WS_METHODS.workspaceLayoutCommands, () =>
    Effect.succeed({ commands: [] }),
  );
  using launch = holdRpc<OrchestrationV2ThreadLaunchInput>(
    ORCHESTRATION_V2_WS_METHODS.launchThread,
    Effect.fail(new LaunchRefused()),
  );
  const draftId = DraftId.make("draft-git-status-pending");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-git-status-pending"),
      envMode: "worktree",
      workspaceExplicit: true,
    });
  await using _app = await openApp(`/draft/${draftId}`);
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
  using _hostClock = hostClockAhead(120_000);
  await userEvent.click(editor);
  await insertText("Start without waiting for status");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(launch.calls).toHaveLength(1));
  expect(launch.calls[0]?.workspaceStrategy).toEqual({ type: "worktree" });
  const projectCheck = page.getByText("Check project and base branch", { exact: true }).first();
  await expect.element(projectCheck).toBeVisible();
  const setup = page.getByRole("region", { name: "Folder copy setup" });
  await expect.element(setup.getByText("Check out files")).toBeVisible();
  await expect.element(setup.getByText("Start agent")).toBeVisible();
  await expect.element(setup.getByText(/^\d\.\ds$/).first()).toBeVisible();
  await userEvent.click(setup.getByRole("button", { name: "Details" }));
  await expect.element(setup.getByText("Project", { exact: true })).toBeVisible();
  launch.release();
  await expect.element(projectCheck).not.toBeInTheDocument();
  await expect.element(editor).toHaveTextContent("Start without waiting for status");
});

it("reports a first send that stopped because the user left, and keeps the draft", async () => {
  using _environment = installFakeEnvironment([]);
  const workspace = Promise.withResolvers<{
    envMode: "local" | "worktree";
    startFromOrigin: boolean;
  }>();
  // A worktree launch waits for the project's layout commands.
  using _layoutCommands = answerRpc(WS_METHODS.workspaceLayoutCommands, () =>
    Effect.succeed({ commands: [] }),
  );
  const draftId = DraftId.make("draft-leave-after-send");
  const projectRef = scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID);
  const other = threadWithHistory("leave-after-send-other", 1);
  useComposerDraftStore.getState().setProjectDraftThreadId(projectRef, draftId, {
    threadId: ThreadId.make("thread-leave-after-send"),
    envMode: "local",
  });
  using _refs = answerRpc(WS_METHODS.vcsListRefs, () =>
    Effect.succeed({
      refs: [],
      isRepo: true,
      hasPrimaryRemote: false,
      nextCursor: null,
      totalCount: 0,
    }),
  );
  const launch = vi.fn(() => Effect.never);
  using _launch = answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, launch);
  await using app = await openApp(`/draft/${draftId}`);
  trackPendingWorkspaceDefault(
    draftId,
    projectRef,
    { envMode: "local", startFromOrigin: false },
    workspace.promise,
  );
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
  await userEvent.click(editor);
  await insertText("send after leaving");
  await userEvent.keyboard("{Enter}");
  await app.router.navigate({ to: `/${ENVIRONMENT_ID}/${other.id}` });
  await vi.waitFor(() =>
    expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${other.id}`),
  );
  workspace.resolve({ envMode: "worktree", startFromOrigin: false });
  await expect.element(page.getByText("Message not sent")).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Open draft", exact: true }));
  await expect.element(editor).toHaveTextContent("send after leaving");
  expect(launch).not.toHaveBeenCalled();

  await userEvent.click(editor);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce());
  await expect.element(page.getByText("Message not sent")).not.toBeInTheDocument();
});

it("a waiting send follows Auto balance to another machine, but not a project switch", async () => {
  const other = EnvironmentId.make("environment-render-other");
  using _environment = installFakeEnvironment([], {
    extraProjects: [{ id: ProjectId.make("project-docs"), title: "docs" }],
    repositoryIdentity: {
      canonicalKey: "github.com/render/render",
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: "https://github.com/render/render",
      },
    },
  });
  let busy = other;
  let reading: Promise<unknown> = Promise.resolve();
  using _resources = answerRpc(WS_METHODS.serverGetHostResources, (_input, environmentId) =>
    Effect.promise(() => reading).pipe(
      Effect.as({
        sampledAt: 0,
        cpuUtilization: environmentId === busy ? 0.9 : 0.1,
        cpuCount: 8,
        availableMemoryBytes: 8_000,
        totalMemoryBytes: 16_000,
      }),
    ),
  );
  const launchedOn: EnvironmentId[] = [];
  using _launch = answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, (_input, environmentId) => {
    launchedOn.push(environmentId);
    return Effect.never;
  });
  const draftId = DraftId.make("draft-auto-moves");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-auto-moves"),
      envMode: "local",
      workspaceExplicit: true,
    });
  await using cleanup = new AsyncDisposableStack();
  cleanup.defer(async () => {
    await runAtomCommand(appAtomRegistry, environmentCatalog.remove, other);
  });
  await using app = await openApp(`/draft/${draftId}`);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    loadBalancingEnabled: true,
    windowLayout: "classic",
  });
  const connectionId = "bearer:other";
  await runAtomCommand(
    appAtomRegistry,
    environmentCatalog.register,
    new BearerConnectionRegistration({
      target: new BearerConnectionTarget({ environmentId: other, label: "Other", connectionId }),
      profile: new BearerConnectionProfile({
        connectionId,
        environmentId: other,
        label: "Other",
        httpBaseUrl: "http://other.test",
        wsBaseUrl: "ws://other.test",
      }),
      credential: new BearerConnectionCredential({ token: "token" }),
    }),
  );
  const draft = () => useComposerDraftStore.getState().getDraftSession(draftId);
  await vi.waitFor(() => expect(draft()?.loadBalancedEnvironmentId).toBe(ENVIRONMENT_ID));
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await insertText("run where there is room");
  busy = ENVIRONMENT_ID;
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(launchedOn).toEqual([other]));
  expect(page.getByText("Message not sent").query()).toBeNull();

  using _files = answerRpc(WS_METHODS.projectsReadFile, () =>
    Effect.succeed({
      relativePath: "t3.json",
      contents: "",
      byteLength: 0,
      truncated: false,
      exists: false,
    }),
  );
  const projectRef = scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID);
  const store = useComposerDraftStore.getState();
  const changedNotice = page.getByText(/^Draft changed while preparing this message/);
  for (const wait of ["pick", "base"] as const) {
    const switched = DraftId.make(`draft-project-switch-${wait}`);
    const loaded = Promise.withResolvers<void>();
    store.setProjectDraftThreadId(projectRef, switched, {
      threadId: ThreadId.make(`thread-project-switch-${wait}`),
      envMode: "worktree",
      workspaceExplicit: true,
      environmentSelection: "auto",
      loadBalancedEnvironmentId: ENVIRONMENT_ID,
    });
    // A model picked by hand moves along, so the switch itself is no edit.
    store.setModelSelection(
      switched,
      { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" },
      { explicit: true },
    );
    const listRefs = vi.fn((_input: never, _environmentId: EnvironmentId) =>
      Effect.promise(() => loaded.promise).pipe(Effect.as({ refs: [] })),
    );
    using _refs = answerRpc(WS_METHODS.vcsListRefs, listRefs);
    if (wait === "pick") reading = loaded.promise;
    await app.router.navigate({ to: "/draft/$draftId", params: { draftId: switched } });
    await expect.element(editor).toHaveTextContent("");
    await userEvent.click(editor);
    await insertText("start in the right place");
    await userEvent.keyboard("{Enter}");
    if (wait === "base")
      await vi.waitFor(() => expect(listRefs).toHaveBeenCalledWith(expect.anything(), other));
    await userEvent.click(page.getByRole("combobox", { name: "render" }));
    await userEvent.click(page.getByRole("option", { name: /docs\s*On / }));
    await vi.waitFor(() => expect(store.getDraftSession(switched)?.environmentId).toBe(other));
    loaded.resolve();
    // The message was meant for the first project, so nothing may start in the picked one.
    await expect.element(changedNotice).toBeVisible();
    expect(launchedOn).toEqual([other]);
  }
});

it.each(["image only", "text with an image"] as const)(
  "a failed first send (%s) keeps the new draft and lets the user copy any failed message text",
  async (kind) => {
    using _environment = installFakeEnvironment([]);
    const slug = kind.replaceAll(" ", "-");
    const draftId = DraftId.make(`draft-${slug}-refused`);
    useComposerDraftStore
      .getState()
      .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
        threadId: ThreadId.make(`thread-${slug}-refused`),
      });
    // A refusal fails at once; an interrupted launch would wait for a reconnect and be resent.
    using launch = holdRpc(
      ORCHESTRATION_V2_WS_METHODS.launchThread,
      Effect.fail(new LaunchRefused()),
    );
    await using _app = await openApp(`/draft/${draftId}`);
    using _uploads = acceptAttachmentUploads();
    const editor = page.getByTestId("composer-editor");
    await expect.element(editor).toBeVisible();
    // The send needs the project, which arrives with the shell snapshot.
    await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

    // Each case starts blank, so the pasted image sits beside the text rather than inline.
    expect(editor.element().textContent).toBe("");
    await userEvent.click(editor);
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    await expect.element(page.getByRole("img", { name: "shot.png" })).toBeVisible();
    if (kind === "text with an image") await insertText("Describe this");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(launch.calls).toHaveLength(1));
    await userEvent.keyboard("next draft");
    await expect.element(editor).toHaveTextContent("next draft");
    launch.release();

    await expect.element(page.getByText("Message not sent")).toBeVisible();
    await expect.element(editor).toHaveTextContent("next draft");
    if (kind === "image only") {
      // With no text there is nothing to copy.
      expect(page.getByText("Copy message", { exact: true }).query()).toBeNull();
      return;
    }

    const copied = new DataTransfer();
    using _copyText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockImplementation(async (text) => {
        copied.setData("text/plain", text);
      });
    using _copy = vi.spyOn(navigator.clipboard, "write").mockImplementation(async (items) => {
      for (const item of items) {
        for (const type of item.types) {
          const blob = await item.getType(type);
          if (type.startsWith("image/")) copied.items.add(new File([blob], "shot.png", { type }));
          else copied.setData(type, await blob.text());
        }
      }
    });
    await page.getByRole("button", { name: "Copy message", exact: true }).click();
    await vi.waitFor(() => expect(copied.getData("text/plain")).toContain("Describe this"));
    await editor.click();
    await act(() =>
      editor
        .element()
        .dispatchEvent(
          new ClipboardEvent("paste", { clipboardData: copied, bubbles: true, cancelable: true }),
        ),
    );
    expect(editor.element().textContent).toContain("Describe this");
    await vi.waitFor(() =>
      expect(page.getByRole("img", { name: "shot.png" }).elements()).toHaveLength(1),
    );
  },
);

it.each(["new", "existing"] as const)(
  "Enter while an image compresses shows a cancellable banner, cancels on edit or Esc, and still sends after leaving a %s thread",
  async (kind) => {
    await page.viewport(1280, 900);
    const thread = threadWithHistory(`upload-wait-${kind}`, 1);
    const other = threadWithHistory(`upload-wait-other-${kind}`, 1);
    using _environment = installFakeEnvironment(kind === "existing" ? [thread, other] : [other], {
      acceptCommands: true,
    });
    const draftId = DraftId.make(`draft-upload-wait-${kind}`);
    if (kind === "new") {
      useComposerDraftStore
        .getState()
        .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
          threadId: thread.id,
        });
    }
    using launch = holdRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, Effect.interrupt);
    await using app = await openApp(
      kind === "new" ? `/draft/${draftId}` : `/${ENVIRONMENT_ID}/${thread.id}`,
    );
    const compressed = Promise.withResolvers<void>();
    compression.gate = compressed.promise;
    using _compression = { [Symbol.dispose]: () => (compression.gate = null) };
    using _uploads = acceptAttachmentUploads();
    const editor = page.getByTestId("composer-editor");
    await expect.element(editor).toBeVisible();
    await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

    await userEvent.click(editor);
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );

    // Enter arms the send and shows the banner plus a disabled spinner button.
    await userEvent.keyboard("check image{Enter}");
    await expect.element(page.getByText("Sending once image is ready")).toBeVisible();
    const waitingButton = page.getByRole("button", { name: "Sending when ready", exact: true });
    await expect.element(waitingButton).toBeDisabled();
    await expect.element(waitingButton).toHaveAttribute("aria-busy", "true");

    // Typing disarms the queued send and keeps the edit.
    await userEvent.keyboard(" now");
    await expect.element(page.getByText("Sending once image is ready")).not.toBeInTheDocument();
    await expect.element(editor).toHaveTextContent("check image now");

    // Enter arms again; Esc cancels cleanly.
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Sending once image is ready")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByText("Sending once image is ready")).not.toBeInTheDocument();

    // Enter arms again; leaving the thread still sends once the image is ready.
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Sending once image is ready")).toBeVisible();
    await app.router.navigate({ to: `/${ENVIRONMENT_ID}/${other.id}` });
    await expect.element(page.getByText(`Answer 0 for upload-wait-other-${kind}.`)).toBeVisible();

    compressed.resolve();
    await vi.waitFor(() => {
      if (kind === "new") {
        expect(launch.calls).toHaveLength(1);
      } else {
        expect(dispatchedCommands()).toContainEqual(
          expect.objectContaining({
            type: "message.dispatch",
            threadId: thread.id,
            attachments: [expect.objectContaining({ type: "image", id: "upload-1" })],
          }),
        );
      }
    });
    launch.release();
  },
);

it("a file picked after the phone composer collapses still attaches", async () => {
  const thread = threadWithHistory("thread-40993", 1);
  using _environment = installFakeEnvironment([thread]);
  await page.viewport(390, 844);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  using _uploads = acceptAttachmentUploads();
  const editor = page.getByTestId("composer-editor");
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await page.getByRole("button", { name: "Expand composer", exact: true }).click();
  await expect.element(editor).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Attach files" })).toBeVisible();
  const input = document.querySelector<HTMLInputElement>(
    'form[data-chat-composer-form] input[type="file"]',
  );
  expect(input).not.toBeNull();

  // Opening the native picker blurs the editor, which collapses the phone composer.
  input!.addEventListener("click", (event) => event.preventDefault(), { once: true });
  await page.getByRole("button", { name: "Attach files" }).click();
  (editor.element() as HTMLElement).blur();
  await expect.element(page.getByRole("button", { name: "Attach files" })).not.toBeInTheDocument();
  const files = new DataTransfer();
  files.items.add(new File([PNG], "picked.png", { type: "image/png" }));
  input!.files = files.files;
  input!.dispatchEvent(new Event("change", { bubbles: true }));

  await page.getByRole("button", { name: "Expand composer", exact: true }).click();
  await expect.element(page.getByRole("img", { name: "picked.png" })).toBeVisible();
});

it("a stashed prompt ending in a file chip restores with the chip", async () => {
  using _environment = installFakeEnvironment([]);
  const draftId = DraftId.make("draft-28338");
  const drafts = useComposerDraftStore.getState();
  drafts.setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
    threadId: ThreadId.make("thread-28338"),
  });
  drafts.setPrompt(draftId, "Check [package.json](package.json) ");
  await using _app = await openApp(`/draft/${draftId}`);
  const chip = page.getByRole("button", { name: "Preview package.json" });
  await expect.element(chip).toBeVisible();
  // The stash shortcut is a no-op until the shell snapshot lists the project.
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("{ControlOrMeta>}s{/ControlOrMeta}");
  await expect.element(chip).not.toBeInTheDocument();
  await userEvent.keyboard("{ControlOrMeta>}s{/ControlOrMeta}");

  await vi.waitFor(() => expect(editor.element().textContent).toContain("Check"));
  expect(editor.element().textContent).not.toContain("[package.json](package.json)");
  await expect.element(chip).toBeVisible();
});

// regression: #52584 "Ask a question" left the caret before the pull request chip, so `/` opened no menu
it("a draft opened with a pull request chip starts with the caret after the chip", async () => {
  using _environment = installFakeEnvironment([]);
  await using app = await openApp("/");
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

  // Mirrors "Ask a question": open a new draft, then write the handoff once navigation resolves.
  const draftId = DraftId.make("draft-52584");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-52584"),
    });
  await act(async () => {
    await app.router.navigate({ to: "/draft/$draftId", params: { draftId } });
    writeHandoffToComposer(
      draftId,
      buildAskAboutPullRequestHandoff({
        number: 7,
        title: "Change README",
        url: "https://github.com/acme/widgets/pull/7",
        headBranch: "feature",
        baseBranch: "main",
        state: "open",
        isDraft: false,
      }),
    );
  });
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor.getByRole("button", { name: /#7/ })).toBeVisible();
  await expect.element(editor).toHaveFocus();

  await insertText("/");
  // Typed text belongs after the chip; before it, `/` touches the chip's link and reads as a path.
  await vi.waitFor(() => expect(editor.element().textContent?.trimEnd().endsWith("/")).toBe(true));
});

it("keeps the first message below a thread error banner", async () => {
  const history = threadWithHistory("error-banner-layout", 1);
  const run = { ...history.runs[0]!, status: "failed" as const };
  const at = run.completedAt ?? DateTime.nowUnsafe();
  const thread = {
    ...history,
    runs: [run],
    items: [
      ...history.items,
      {
        id: TurnItemId.make("thread-error"),
        threadId: history.id,
        runId: run.id,
        nodeId: run.rootNodeId,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 2,
        type: "error" as const,
        status: "failed" as const,
        title: null,
        startedAt: at,
        completedAt: at,
        updatedAt: at,
        failure: {
          class: "provider_error" as const,
          message: "The provider stopped.",
          code: null,
          retryable: null,
        },
      },
    ],
  };
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const error = page.getByText("The provider stopped.", { exact: true }).first();
  await expect.element(error).toBeVisible();
  await expect.element(page.getByText(`${thread.id}: question 0`)).toBeVisible();
  const lane = document.querySelector(".chat-banner-lane");
  const timeline = document.querySelector(".messages-timeline-scroll");
  expect(lane).not.toBeNull();
  expect(timeline).not.toBeNull();
  expect(timeline!.getBoundingClientRect().top).toBeGreaterThanOrEqual(
    lane!.getBoundingClientRect().bottom,
  );
});

it("a message sends in browsers without Promise.withResolvers, such as Safari before 17.4", async () => {
  const thread = threadWithHistory("send-old-safari", 1);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await insertText("Hi?");

  const withResolvers = Object.getOwnPropertyDescriptor(Promise, "withResolvers")!;
  using _oldSafari = {
    [Symbol.dispose]: () => Object.defineProperty(Promise, "withResolvers", withResolvers),
  };
  Reflect.deleteProperty(Promise, "withResolvers");
  await userEvent.keyboard("{Enter}");

  await vi.waitFor(() =>
    expect(dispatchedCommands().map((command) => command.type)).toContain("message.dispatch"),
  );
  await expect.element(editor).not.toHaveTextContent("Hi?");
});

it("a rejected send leaves the timeline when a new draft was typed meanwhile", async () => {
  await page.viewport(1280, 900);
  const thread = threadWithHistory("rejected-send", 1);
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: (command) => command.type === "message.dispatch",
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("Failed prompt{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands().map((command) => command.type)).toContain("message.dispatch"),
  );
  await expect.element(page.getByText("Failed prompt")).toBeVisible();
  await userEvent.keyboard("Next draft");

  await rejectPendingCommand("Attachment 'sample.png' cannot be sent.");

  await expect.element(page.getByText("Attachment 'sample.png' cannot be sent.")).toBeVisible();
  await expect.element(page.getByText("Failed prompt")).not.toBeInTheDocument();
  expect(editor.element().textContent).toContain("Next draft");
});

it("a send leaves a queued message alone that was opened for an edit before it ended", async () => {
  await page.viewport(1280, 900);
  const history = threadWithHistory("rejected-send-edit", 1);
  const queuedRun = {
    ...history.runs[0]!,
    id: RunId.make("queued-run"),
    ordinal: 2,
    userMessageId: MessageId.make("queued-user"),
    status: "queued" as const,
    startedAt: null,
    completedAt: null,
  };
  const thread = { ...history, runs: [...history.runs, queuedRun] };
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: (command) => command.type === "message.dispatch",
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("Failed prompt");
  // The send waits for this image, so it clears its draft after the edit opened.
  const image = { id: "image", name: "shot.png", file: new File([PNG], "shot.png"), hidden: false };
  const draftKey = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, thread.id));
  addPreparingComposerImages(draftKey, [image]);
  await userEvent.keyboard("{Enter}");
  await userEvent.click(page.getByRole("button", { name: /^1 message waits$/ }));
  await userEvent.click(page.getByLabelText("Edit queued message"));
  // The placeholder of a queued run whose message is not loaded.
  await expect.element(editor).toHaveTextContent("Queued message");
  removePreparingComposerImages(draftKey, new Set([image.id]));
  await vi.waitFor(() =>
    expect(dispatchedCommands().map((command) => command.type)).toContain("message.dispatch"),
  );

  await rejectPendingCommand("The message was refused.");
  await expect.element(page.getByText("The message was refused.")).toBeVisible();
  await expect.element(editor).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ type: "queued-run.edit", text: "Queued message" }),
    ),
  );
});

const progressCases = (["standard", "monospace", "terminal"] as const).flatMap((look) =>
  (["brief", "normal", "everything"] as const).map(
    (detail) =>
      ({
        look,
        detail,
        width: detail === "brief" ? 390 : 1100,
        theme: detail === "normal" ? "dark" : "light",
      }) as const,
  ),
);

it.each(progressCases)(
  "keeps progress steady in $look / $detail at $width pixels",
  async ({ look, detail, width, theme }) => {
    await import("~/index.css");
    await page.viewport(width, 800);
    const originalMode = getThemeSnapshot().appearanceMode;
    using _theme = {
      [Symbol.dispose]: () => {
        setAppearanceMode(originalMode);
      },
    };
    const base = threadWithHistory("task-progress", 1);
    const run = {
      ...base.runs[0]!,
      status: "running" as const,
      startedAt: null,
      completedAt: null,
    };
    const thread = {
      ...base,
      runs: [
        run,
        {
          ...run,
          id: RunId.make("progress-queued-run"),
          ordinal: 2,
          userMessageId: MessageId.make("progress-queued-user"),
          status: "queued" as const,
          startedAt: null,
        },
      ],
      shell: {
        activeRunId: run.id,
        status: "running" as const,
        todoProgress: { current: 2, total: 3 },
      },
      projection: {
        plans: [
          {
            id: PlanId.make("task-progress-plan"),
            threadId: base.id,
            nodeId: NodeId.make("task-progress-node"),
            runId: run.id,
            reportedByRunId: run.id,
            kind: "todo_list" as const,
            status: "active" as const,
            steps: [
              { id: "read", text: "Read the map", status: "completed" as const },
              { id: "draw", text: "Draw the route", status: "running" as const },
              { id: "check", text: "Check each turn", status: "pending" as const },
            ],
          },
        ],
      },
    };
    using _environment = installFakeEnvironment([thread]);
    await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`, () => {
      __setClientSettingsForTests({
        ...DEFAULT_CLIENT_SETTINGS,
        onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
        look,
        chatDetail: detail,
      });
    });
    await act(() => {
      setAppearanceMode(theme);
    });
    expect(getRenderedAppearance()).toBe(theme);
    const progress = page.getByRole("button", {
      name: /Draw the route.*2 of 3.*Check each turn.*1 message waits/,
    });
    await expect.element(progress).toBeVisible();
    expect(document.querySelectorAll("[data-chat-progress]")).toHaveLength(1);

    const editor = page.getByTestId("composer-editor");
    const top = editor.element().getBoundingClientRect().top;
    const answer = base.items.find((item) => item.type === "assistant_message")!;
    const notes = [
      "The route starts at the trailhead and follows the river to the footbridge.",
      "The new map marks the overlook and the fork where the trail heads uphill.",
      "The return loop follows the ridge. I’ll check that the two turns are easy to spot on a small screen.",
    ];
    for (const index of [1, 2, 3]) {
      const text = `Drawing the route, part ${index}.\n\n${notes.slice(0, index).join("\n\n")}`;
      pushThreadEvent({
        id: EventId.make(`progress-stream-${index}`),
        type: "turn-item.updated",
        threadId: thread.id,
        occurredAt: answer.updatedAt,
        payload: { ...answer, status: "running", completedAt: null, text },
      });
      await expect
        .element(page.getByText(`Drawing the route, part ${index}.`, { exact: false }))
        .toBeVisible();
      expect(editor.element().getBoundingClientRect().top).toBeCloseTo(top, 0);
    }
    const pictures = import.meta.env.VITE_PROGRESS_PICTURES;
    if (pictures) {
      await page.screenshot({
        path: `${pictures}/${look}-${detail}-${theme}-${width}.png`,
        scale: "css",
      } as never);
    }
    await progress.click();
    await expect.element(page.getByLabelText("Edit queued message")).toBeVisible();
    await expect.element(page.getByText("Read the map", { exact: false })).toBeVisible();
    const groups = Array.from(
      document.querySelectorAll('[role="dialog"] section > h3'),
      (group) => group.textContent,
    );
    expect(groups).toEqual(["Tasks", "Queued messages"]);
    expect(editor.element().getBoundingClientRect().top).toBeCloseTo(top, 0);
    if (pictures) {
      await page.screenshot({
        path: `${pictures}/${look}-${detail}-${theme}-${width}-open.png`,
        scale: "css",
      } as never);
    }
  },
);

it.each([
  { theme: "light", width: 1280, at: Date.UTC(2100, 0, 1), offered: true },
  { theme: "dark", width: 1280, at: Date.UTC(2100, 0, 1), offered: true },
  { theme: "light", width: 390, at: Date.UTC(2100, 0, 1), offered: true },
  { theme: "light", width: 1280, at: Date.UTC(2020, 0, 1), offered: false },
  { theme: "dark", width: 1280, at: Date.UTC(2100, 0, 1), offered: false, moved: true },
  // The prompt of the history came after the files were put back.
  { theme: "light", width: 1280, at: Date.UTC(2100, 0, 1), offered: false, back: true },
] as const)(
  "offers to undo a rewind's files: $offered ($theme, $width)",
  async ({ theme, width, at, offered, ...rest }) => {
    await import("~/index.css");
    await page.viewport(width, 800);
    const originalMode = getThemeSnapshot().appearanceMode;
    using _theme = { [Symbol.dispose]: () => setAppearanceMode(originalMode) };
    const requestId = CommandId.make("rewind");
    const back = "back" in rest;
    const history = threadWithHistory(`rewind-undo-${theme}-${width}-${offered}`, 1);
    const thread = {
      ...history,
      ...(back
        ? {
            projection: {
              messages: [
                {
                  createdBy: "user" as const,
                  creationSource: "web" as const,
                  id: MessageId.make("after-the-undo"),
                  threadId: history.id,
                  runId: history.runs[0]!.id,
                  nodeId: null,
                  role: "user" as const,
                  text: "Go on",
                  attachments: [],
                  streaming: false,
                  createdAt: DateTime.makeUnsafe(Date.UTC(2100, 0, 2)),
                  updatedAt: DateTime.makeUnsafe(Date.UTC(2100, 0, 2)),
                },
              ],
            },
          }
        : {}),
      worktreePath: "/workspace/copy",
      rollbackUndo: {
        requestId,
        at,
        undone: back,
        folders: [],
        earlier: [],
        worktreePath: "moved" in rest ? "/workspace/before" : "/workspace/copy",
      },
    };
    using _environment = installFakeEnvironment([thread]);
    const undone: Array<unknown> = [];
    using _undo = answerRpc(WS_METHODS.workspaceUndoRewind, (input) => {
      undone.push(input);
      return Effect.void;
    });
    await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
    setAppearanceMode(theme);
    const undo = page.getByRole("button", { name: "Undo", exact: true });
    if (!offered) {
      await expect.element(page.getByTestId("composer-editor")).toBeVisible();
      await expect.element(undo).not.toBeInTheDocument();
      await expect.element(page.getByText("Your files are back.")).not.toBeInTheDocument();
      return;
    }
    await expect.element(undo).toBeInViewport({ ratio: 1 });
    const pictures = import.meta.env.VITE_PROGRESS_PICTURES;
    if (pictures) {
      await page.screenshot({
        path: `${pictures}/rewind-undo-${theme}-${width}.png`,
        scale: "css",
      } as never);
    }
    await undo.click();
    await vi.waitFor(() => expect(undone).toMatchObject([{ threadId: thread.id, requestId }]));
  },
);

it("Enter on an empty prompt resumes an interrupted thread", async () => {
  await page.viewport(1280, 900);
  const history = threadWithHistory("interrupted", 1);
  const interruptedRun = { ...history.runs[0]!, status: "interrupted" as const };
  const thread = { ...history, runs: [interruptedRun] };
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByRole("button", { name: "Resume chat" })).toBeVisible();

  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{Enter}");

  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ manualContinuationOfRunId: interruptedRun.id }),
    ),
  );
});

it("continues a chat that a restart cut off only from its notice", async () => {
  await page.viewport(1280, 900);
  const history = threadWithHistory("cut-by-restart", 1);
  const cutRun = { ...history.runs[0]!, status: "cancelled" as const, cutByRestart: true as const };
  using _environment = installFakeEnvironment([{ ...history, runs: [cutRun] }], {
    acceptCommands: true,
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${history.id}`);
  await expect.element(page.getByText("Fox restarted while this was running.")).toBeVisible();
  expect(page.getByRole("button", { name: "Resume chat" }).query()).toBeNull();

  await page.getByRole("button", { name: "Continue", exact: true }).click();

  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ manualContinuationOfRunId: cutRun.id }),
    ),
  );
});

it.each([true, false])(
  "goes on from the failure line when the agent had the message = %s",
  async (received) => {
    await page.viewport(1280, 900);
    const history = threadWithHistory("failed-turn", 1);
    const run = history.runs[0]!;
    const attemptId = RunAttemptId.make("attempt-failed-turn");
    const failedRun = { ...run, status: "failed" as const, rootNodeId: NodeId.make("root") };
    const at = run.requestedAt;
    const error = {
      id: TurnItemId.make("error"),
      threadId: history.id,
      runId: run.id,
      nodeId: failedRun.rootNodeId,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 9,
      type: "error" as const,
      status: "failed" as const,
      title: "Failed",
      startedAt: at,
      completedAt: at,
      updatedAt: at,
      failure: {
        class: "provider_error",
        message: "Something broke.",
        code: null,
        retryable: null,
      },
    };
    const waiting = {
      ...error,
      id: TurnItemId.make("waiting"),
      type: "system_notice" as const,
      status: "completed" as const,
      title: "Trying again",
      message: outageRetryNotice(4),
      level: "info",
    };
    using _environment = installFakeEnvironment(
      [
        {
          ...history,
          runs: [failedRun],
          projection: {
            turnItems: [error, waiting],
            attempts: [{ id: attemptId, runId: run.id, attemptOrdinal: 1, reason: "initial" }],
            providerTurns: received ? [{ runAttemptId: attemptId, status: "failed" }] : [],
          },
        } as never,
      ],
      { acceptCommands: true },
    );
    await using _app = await openApp(`/${ENVIRONMENT_ID}/${history.id}`);
    await expect.element(page.getByText("Something broke.").first()).toBeVisible();

    await page.getByRole("button", { name: "Stop trying", exact: true }).click();
    await vi.waitFor(() =>
      expect(dispatchedCommands()).toContainEqual(
        expect.objectContaining({ type: "thread.stop", threadId: history.id }),
      ),
    );

    await page
      .getByRole("button", { name: received ? "Continue" : "Send again", exact: true })
      .click();

    await vi.waitFor(() =>
      expect(dispatchedCommands()).toContainEqual(
        expect.objectContaining({ manualContinuationOfRunId: run.id }),
      ),
    );
  },
);

it.each(["cancelled", "failed"] as const)(
  "puts the message of a %s turn back for an agent that cannot reopen its conversation",
  async (status) => {
    await page.viewport(1280, 900);
    const base = coldClaudeThread(`cut-without-resume-${status}`);
    const at = base.providerThreads[0]!.createdAt;
    const sessionId = ProviderSessionId.make("session-without-resume");
    const attemptId = RunAttemptId.make("attempt-without-resume");
    const providerThread = { ...base.providerThreads[0]!, providerSessionId: sessionId };
    const run = {
      ...base.runs.at(-1)!,
      status,
      ...(status === "cancelled" ? { cutByRestart: true as const } : {}),
      rootNodeId: NodeId.make("root"),
      providerThreadId: providerThread.id,
    };
    const thread = {
      ...base,
      runs: [...base.runs.slice(0, -1), run],
      providerThreads: [providerThread],
      projection: {
        ...(status === "failed"
          ? {
              turnItems: [
                {
                  id: TurnItemId.make("error"),
                  threadId: base.id,
                  runId: run.id,
                  nodeId: run.rootNodeId,
                  providerThreadId: null,
                  providerTurnId: null,
                  nativeItemRef: null,
                  parentItemId: null,
                  ordinal: 9,
                  type: "error",
                  status: "failed",
                  title: "Failed",
                  startedAt: at,
                  completedAt: at,
                  updatedAt: at,
                  failure: {
                    class: "provider_error",
                    message: "Something broke.",
                    code: null,
                    retryable: null,
                  },
                },
              ],
            }
          : {}),
        attempts: [{ id: attemptId, runId: run.id, attemptOrdinal: 1, reason: "initial" }],
        providerTurns: [{ runAttemptId: attemptId, status }],
        providerSessions: [
          {
            id: sessionId,
            driver: CLAUDE_DRIVER,
            providerInstanceId: CLAUDE,
            status: "stopped",
            lastError: null,
            createdAt: at,
            updatedAt: at,
            capabilities: {
              sessions: {},
              threads: {},
              turns: { supportsNativeResume: false },
              context: {},
              checkpointing: {},
            },
          },
        ],
        messages: [
          {
            id: run.userMessageId,
            threadId: base.id,
            runId: run.id,
            role: "user",
            createdBy: "user",
            creationSource: "web",
            text: "Fix the parser",
            attachments: [
              {
                type: "image",
                id: "picture",
                name: "parser.png",
                mimeType: "image/png",
                sizeBytes: 8,
              },
            ],
            streaming: false,
            createdAt: at,
            updatedAt: at,
          },
        ],
      } as never,
    };
    using _environment = installFakeEnvironment([thread], { acceptCommands: true });
    await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
    const editor = page.getByTestId("composer-editor");
    await userEvent.click(editor);
    await userEvent.keyboard("Also this");

    await expect.element(page.getByText("Add the attachments again.")).toBeVisible();
    await page.getByRole("button", { name: "Send again" }).click();

    await expect.element(editor).toHaveTextContent("Also thisFix the parser");
    expect(dispatchedCommands().map((command) => command.type)).not.toContain("message.dispatch");
  },
);

it("Escape in the empty composer shows Stop as Stopping, like a click", async () => {
  await page.viewport(1280, 900);
  const history = threadWithHistory("stopping", 1);
  const runningRun = { ...history.runs[0]!, status: "running" as const, completedAt: null };
  const thread = { ...history, runs: [runningRun] };
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByRole("button", { name: "Stop generation" })).toBeVisible();

  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{Escape}");

  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ type: expect.stringMatching(/^(thread\.stop|run\.interrupt)$/) }),
    ),
  );
  // The accepted interrupt's events never arrive, so the run stays active, as it does while
  // the provider is still stopping.
  await expect
    .element(page.getByRole("button", { name: "Stopping" }), { timeout: 2_000 })
    .toBeDisabled();
});

it("shows the Stop shortcut only where Escape can interrupt the run", async () => {
  const history = threadWithHistory("stop-shortcut-focus", 1);
  const thread = {
    ...history,
    runs: [{ ...history.runs[0]!, status: "running" as const, completedAt: null }],
  };
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    cloudVoiceTranscription: true,
  });
  chooseAudioDestination({ kind: "cloud", provider: "openai", environmentId: ENVIRONMENT_ID });
  using _destination = { [Symbol.dispose]: () => chooseAudioDestination(null) };
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const editor = page.getByTestId("composer-editor");
  const activity = page.getByTestId("chat-live-activity");
  const showsEscapeHint = () =>
    /\bEsc\b[^]*\bto stop\b/i.test(activity.element().textContent ?? "");
  await expect.element(activity).toBeVisible();
  await expect.poll(showsEscapeHint).toBe(true);
  await editor.click();
  await insertText("Keep this draft");
  await expect.element(editor).toHaveTextContent("Keep this draft");
  await expect.element(editor).toHaveFocus();
  await expect.poll(showsEscapeHint).toBe(false);
  await userEvent.keyboard("{Escape}");
  expect(dispatchedCommands()).not.toContainEqual(
    expect.objectContaining({ type: expect.stringMatching(/^(thread\.stop|run\.interrupt)$/) }),
  );

  (editor.element() as HTMLElement).blur();
  await expect.poll(showsEscapeHint).toBe(true);
  await page.getByRole("button", { name: "Start voice input" }).click();
  await expect.element(page.getByRole("button", { name: "Stop voice input" })).toBeVisible();
  (editor.element() as HTMLElement).blur();
  await expect.poll(showsEscapeHint).toBe(false);
  await userEvent.keyboard("{Escape}");
  const startVoice = page.getByRole("button", { name: "Start voice input" });
  await expect.element(startVoice).toBeVisible();
  await expect
    .poll(() => {
      (startVoice.element() as HTMLElement).focus();
      return showsEscapeHint();
    })
    .toBe(true);
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ type: expect.stringMatching(/^(thread\.stop|run\.interrupt)$/) }),
    ),
  );
});

it("/side sends the draft's attachments and context, and keeps them when it does not start", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("side-attachments", 1);
  let holdFork = false;
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: (command) => holdFork && command.type === "thread.fork",
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  using _uploads = acceptAttachmentUploads();
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  const editor = page.getByRole("textbox", { name: `Message ${thread.title}`, exact: true });
  const image = page.getByRole("img", { name: "shot.png" });
  const sendImageToSideChat = async () => {
    await userEvent.click(editor);
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    await expect.element(image).toBeVisible();
    await insertText("/side what is this?");
    await userEvent.keyboard("{Enter}");
    await expect.element(image).not.toBeInTheDocument();
  };
  // The tab opens once the start finished; until then `/side` refuses another side chat.
  const sideChatTabs = page.getByRole("button", { name: "Side chat", exact: true });
  const sentMessage = async (fields: Record<string, unknown>, openTabs: number) => {
    await vi.waitFor(() =>
      expect(dispatchedCommands()).toContainEqual(
        expect.objectContaining({ type: "message.dispatch", ...fields }),
      ),
    );
    await expect.element(sideChatTabs).toHaveLength(openTabs);
  };

  await sendImageToSideChat();
  await sentMessage(
    {
      text: "what is this?",
      attachments: [expect.objectContaining({ type: "image", id: "upload-1" })],
      context: {
        version: 1,
        records: [expect.objectContaining({ kind: "image", attachmentId: "upload-1" })],
      },
    },
    1,
  );

  // A reply alone is enough to send.
  await page.getByRole("button", { name: "Reply to this response" }).first().click();
  await userEvent.click(editor);
  await insertText("/side ");
  await userEvent.keyboard("{Enter}");
  await sentMessage(
    {
      context: expect.objectContaining({
        records: [expect.objectContaining({ kind: "response" })],
      }),
    },
    2,
  );

  // A failed start puts the message back after the draft typed meanwhile.
  holdFork = true;
  await sendImageToSideChat();
  await insertText("next draft");
  await vi.waitFor(() =>
    expect(dispatchedCommands().filter((command) => command.type === "thread.fork")).toHaveLength(
      3,
    ),
  );
  await rejectPendingCommand("Side chats are paused.");
  await expect.element(image).toBeVisible();
  await vi.waitFor(() =>
    expect((editor.element() as HTMLElement).innerText.split("\n").filter(Boolean)).toEqual([
      "next draft",
      "/side what is this?",
    ]),
  );
});

it("/fork from the command menu leaves a draft with an image alone, as sending /fork does", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("fork-attachments", 1);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  using _uploads = acceptAttachmentUploads();
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  const editor = page.getByRole("textbox", { name: `Message ${thread.title}`, exact: true });
  await userEvent.click(editor);
  const clipboardData = new DataTransfer();
  clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
  editor
    .element()
    .dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  await expect.element(page.getByRole("img", { name: "shot.png" })).toBeVisible();
  await insertText("/fork");
  await userEvent.click(page.getByText("/fork", { exact: true }).last());

  await expect
    .poll(() => dispatchedCommands().filter((command) => command.type === "thread.fork"), {
      timeout: 1_000,
    })
    .toHaveLength(0);
  await expect.element(page.getByRole("img", { name: "shot.png" })).toBeVisible();
});

it("/race opens the race picker outside the Terminal look, above matching skills", async () => {
  const thread = threadWithHistory("race", 1);
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    providers: [
      {
        ...CODEX_PROVIDER,
        skills: [
          { name: "attack-path-analysis", path: "/skills/a", enabled: true },
          { name: "race-review", path: "/skills/r", enabled: true },
        ],
      },
    ],
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("/race");
  await expect
    .element(page.getByRole("option", { name: "/race", exact: false }).first())
    .toBeVisible();
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByRole("dialog", { name: "Race this task" })).toBeVisible();
  await expect.element(editor).toHaveTextContent("");
});

it("keeps a space between the typed text and a saved prompt", async () => {
  const thread = threadWithHistory("saved-prompt", 1);
  using _environment = installFakeEnvironment([thread], { savedPrompts: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("Please look at this.");
  await vi.waitFor(() => expect(readPromptTarget()).not.toBeNull());
  readPromptTarget()!.use("Fix the tests");
  await expect.element(editor).toHaveTextContent("Please look at this. Fix the tests");
});

it("configures a race from the model picker with an effort for each selected model", async () => {
  const thread = threadWithHistory("race-in-picker", 1);
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    providers: [
      {
        ...CODEX_PROVIDER,
        models: CODEX_PROVIDER.models.map((model) => ({
          ...model,
          capabilities: {
            optionDescriptors: [
              {
                id: "reasoningEffort",
                role: "reasoning",
                type: "select",
                label: "Thinking",
                options: [
                  { id: "low", label: "Low", isDefault: true },
                  { id: "high", label: "High" },
                ],
              },
            ],
          },
        })),
      },
    ],
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const trigger = document.querySelector<HTMLElement>("[data-chat-provider-model-picker]");
  if (!trigger) throw new Error("composer model picker trigger missing");
  await userEvent.click(trigger);
  const picker = page.getByRole("dialog", { name: "Choose model" });
  const race = picker.getByRole("button", { name: "Race", exact: true });
  (race.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(picker.getByRole("combobox", { name: "Search models..." })).toHaveFocus();
  (picker.getByRole("button", { name: "Cancel" }).element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(race).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(picker.getByText("2 selected")).toBeVisible();
  await picker.getByRole("combobox", { name: /Effort for .*GPT-5.4/ }).selectOptions("high");
  await picker.getByRole("option", { name: /GPT-5.5/ }).click();
  await expect.element(picker.getByText("1 selected")).toBeVisible();
  await expect.element(picker.getByRole("button", { name: "Done" })).toBeDisabled();
  await picker.getByRole("option", { name: /GPT-5.5/ }).click();
  await expect
    .element(picker.getByRole("combobox", { name: /Effort for .*GPT-5.4/ }))
    .toHaveValue("high");
  await picker.getByRole("button", { name: "Done" }).click();
  await expect.element(picker).not.toBeInTheDocument();
  await expect.element(page.getByText("Race: GPT-5.4, GPT-5.5")).toBeVisible();
});

it("opens the signed-out agent from its chat notice", async () => {
  const thread = threadWithHistory("signed-out-agent", 1);
  using _environment = installFakeEnvironment([thread], {
    providers: [
      {
        ...CODEX_PROVIDER,
        status: "error",
        auth: { status: "unauthenticated" },
        setup: { canInstall: false, canAuthenticate: true },
      },
    ],
  });
  await using app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const notice = page.getByRole("status").filter({ hasText: /Codex is not signed in/ });
  await expect.element(notice).toBeVisible();
  await notice.getByRole("button", { name: "Open agent settings", exact: true }).click();
  await expect
    .poll(() => app.router.state.location)
    .toMatchObject({
      pathname: "/settings/providers",
      search: { environmentId: ENVIRONMENT_ID, instanceId: CODEX_PROVIDER.instanceId },
    });
});

it("opens the matching agent from a signed-out model picker result", async () => {
  const thread = threadWithHistory("model-agent-sign-in", 0);
  using _environment = installFakeEnvironment([thread], {
    providers: [
      CODEX_PROVIDER,
      { ...CLAUDE_PROVIDER, status: "error", auth: { status: "unauthenticated" }, models: [] },
    ],
  });
  await using app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const trigger = document.querySelector<HTMLElement>("[data-chat-provider-model-picker]");
  if (!trigger) throw new Error("composer model picker trigger missing");
  await userEvent.click(trigger);
  const picker = page.getByRole("dialog", { name: "Choose model" });
  await userEvent.type(picker.getByPlaceholder("Search models..."), "Claude");
  await expect.element(picker.getByText(/^Sign in to Claude/)).toBeVisible();
  await picker.getByRole("button", { name: "Open agent settings", exact: true }).click();
  await expect
    .poll(() => app.router.state.location)
    .toMatchObject({
      pathname: "/settings/providers",
      search: { environmentId: ENVIRONMENT_ID, instanceId: CLAUDE_PROVIDER.instanceId },
    });
});

it("the race picker lists an agent that is not ready, and opens its settings", async () => {
  const thread = threadWithHistory("race-unready", 1);
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    settings: { providerInstances: { antigravity: { driver: "antigravity", enabled: true } } },
    providers: [
      CODEX_PROVIDER,
      {
        ...CLAUDE_PROVIDER,
        instanceId: "antigravity",
        driver: "antigravity",
        displayName: "Antigravity",
        status: "warning",
        auth: { status: "unknown" },
      },
    ],
  });
  await using app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("/race");
  await expect.element(page.getByRole("option", { name: "/race", exact: false })).toBeVisible();
  await userEvent.keyboard("{Enter}");
  const picker = page.getByRole("dialog", { name: "Race this task" });
  const row = picker.getByRole("checkbox", { name: /Antigravity.*Sign-in not checked/ });
  await expect.element(row).toBeDisabled();
  await userEvent.click(
    picker.getByRole("button", { name: "Provider settings for Antigravity", exact: true }),
  );
  await expect
    .poll(() => app.router.state.location)
    .toMatchObject({
      pathname: "/settings/providers",
      search: { environmentId: ENVIRONMENT_ID, instanceId: "antigravity" },
    });
});

it("/side in a thread pop-out starts nothing and keeps the draft", async () => {
  const thread = threadWithHistory("side-popout", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const prompt = "/side what is this?";
  useComposerDraftStore.getState().setPrompt(threadRef, prompt);

  expect(await openThreadPopout(threadRef, () => import("./threadPopoutChat"))).toBe(true);
  const popout = threadPopoutWindow(threadRef)!.document;
  const send = await vi.waitFor(() => {
    const button = popout.querySelector<HTMLButtonElement>('button[type="submit"]');
    expect(button?.disabled).toBe(false);
    return button!;
  });
  send.click();

  // The text once went to the thread as an ordinary message.
  await vi.waitFor(() =>
    expect(`${document.body.textContent}${popout.body.textContent}`).toContain(
      "Side chat not started",
    ),
  );
  expect(dispatchedCommands().map((sent) => sent.type)).not.toContain("message.dispatch");
  expect(readComposerDraftPrompt(threadRef)).toBe(prompt);
});

it("returns focus to the pop-out composer when one of its menus closes", async () => {
  const thread = threadWithHistory("menu-focus-popout", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  expect(await openThreadPopout(threadRef, () => import("./threadPopoutChat"))).toBe(true);
  const popoutWindow = threadPopoutWindow(threadRef)!;
  const popout = popoutWindow.document;
  const trigger = await vi.waitFor(() => {
    const button = popout.querySelector<HTMLButtonElement>('button[aria-label^="GPT-5.4"]');
    expect(button).not.toBeNull();
    return button!;
  });
  // The main window keeps focus on its own field while the user works in the pop-out.
  const mainInput = document.body.appendChild(document.createElement("input"));
  using _mainInput = { [Symbol.dispose]: () => mainInput.remove() };
  mainInput.focus();

  await act(async () => {
    trigger.focus();
    trigger.click();
  });
  await vi.waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("true"));
  const PopoutKeyboardEvent = (popoutWindow as typeof window).KeyboardEvent;
  await act(async () => {
    popout.activeElement?.dispatchEvent(
      new PopoutKeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });

  await vi.waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("false"));
  await vi.waitFor(() =>
    expect(popout.activeElement?.getAttribute("contenteditable")).toBe("true"),
  );
});

it("copies selected Markdown and user context chips in a thread pop-out", async () => {
  const baseThread = threadWithHistory("copy-popout", 1);
  const messageContext = buildMessageContext({
    terminalContexts: [
      {
        id: "term-popout-1",
        threadId: baseThread.id,
        createdAt: "2026-01-01T00:00:00.000Z",
        terminalId: "default",
        terminalLabel: "Terminal 1",
        lineStart: 1,
        lineEnd: 2,
        text: "echo popout-context-ok",
      },
    ],
    reviewComments: [],
    previewAnnotations: [],
  })!;
  const terminalRecord = messageContext.records[0]!;
  const userMessageText = `Check ${formatComposerContextReference(terminalRecord)} please`;
  const firstUserItem = baseThread.items[0]!;
  const thread = {
    ...baseThread,
    items: [
      firstUserItem.type === "user_message"
        ? { ...firstUserItem, text: userMessageText, context: messageContext }
        : firstUserItem,
      ...baseThread.items.slice(1),
    ],
  };
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const answer = `Answer 0 for ${thread.id}.`;
  await expect.element(page.getByText(answer)).toBeVisible();

  expect(await openThreadPopout(threadRef, () => import("./threadPopoutChat"))).toBe(true);
  const popout = threadPopoutWindow(threadRef)!.document;
  const paragraph = await vi.waitFor(() => {
    const match = [...popout.querySelectorAll("p")].find((p) => p.textContent === answer);
    expect(match).toBeDefined();
    return match!;
  });
  const range = popout.createRange();
  range.selectNodeContents(paragraph);
  const selection = popout.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  const clipboardData = new DataTransfer();
  paragraph.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, clipboardData }));

  // The handler once read the main window's selection and left the copy to the browser.
  expect(clipboardData.getData("text/plain")).toBe(answer);

  // Context chips were dropped because the handler read the main window's empty selection.
  window.getSelection()?.removeAllRanges();
  const userParagraph = await vi.waitFor(() => {
    const match = [...popout.querySelectorAll("p")].find(
      (p) => p.textContent?.includes("Check") && p.textContent?.includes("please"),
    );
    expect(match).toBeDefined();
    return match!;
  });
  const userRange = popout.createRange();
  userRange.selectNodeContents(userParagraph);
  selection.removeAllRanges();
  selection.addRange(userRange);
  const userClipboardData = new DataTransfer();
  userParagraph.dispatchEvent(
    new ClipboardEvent("copy", {
      bubbles: true,
      cancelable: true,
      clipboardData: userClipboardData,
    }),
  );

  expect(userClipboardData.getData("text/plain")).toBe(userMessageText);
  // Chips are buttons, which the rich text copy drops as controls.
  const pasted = new DOMParser().parseFromString(
    userClipboardData.getData("text/html"),
    "text/html",
  );
  expect(pasted.body.textContent).toBe(`Check ${terminalRecord.label} please`);
  expect(pasted.querySelector("button, svg")).toBeNull();
  expect(
    decodeComposerContextFragment(userClipboardData.getData(COMPOSER_CONTEXT_CLIPBOARD_MIME))
      ?.records,
  ).toEqual([terminalRecord]);
});

it("accepts a suggested prompt when clicking the Tab hint", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const thread = threadWithHistory("thread-desktop-suggestion", 1);
  using _environment = installFakeEnvironment([thread], {
    settings: { promptSuggestionsEnabled: true },
  });
  using _suggestion = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion, () =>
    Stream.make({ runId: thread.runs[0]!.id, text: "Run the checks" }).pipe(
      Stream.concat(Stream.never),
    ),
  );
  await page.viewport(1280, 800);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await page.getByRole("button", { name: "Use suggested prompt" }).click();
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveFocus();
  await expect.element(editor).toHaveTextContent("Run the checks");
});

it("shows and accepts a suggested prompt on touch-only iPad and collapsed phone composers", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const thread = threadWithHistory("thread-touch-suggestion", 1);
  const runId = thread.runs[0]!.id;
  using _environment = installFakeEnvironment([thread], {
    settings: { promptSuggestionsEnabled: true },
  });
  using _suggestion = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion, () =>
    Stream.make({ runId, text: "Check the touch composer tests" }).pipe(
      Stream.concat(Stream.never),
    ),
  );
  const realMatchMedia = window.matchMedia.bind(window);
  using _touchOnly = vi.spyOn(window, "matchMedia").mockImplementation((query) => {
    if (query === "(any-pointer: fine)" || query === "(pointer: coarse)") {
      return {
        matches: query === "(pointer: coarse)",
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      } as MediaQueryList;
    }
    return realMatchMedia(query);
  });
  await page.viewport(390, 844);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);

  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  // Collapsed phone composer surfaces the suggestion before expanding.
  await expect
    .element(page.getByRole("button", { name: "Expand composer" }))
    .toHaveTextContent("Check the touch composer tests");
  await page.getByRole("button", { name: "Expand composer" }).click();
  await page.getByRole("button", { name: "Use suggested prompt" }).click();
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveTextContent("Check the touch composer tests");
  await userEvent.click(editor);
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}{Backspace}");
  await vi.waitFor(() => expect(editor.element().textContent).toBe(""));

  // At iPad width with no fine pointer, the expanded composer shows and accepts the suggestion.
  await page.viewport(820, 1180);
  await expect.element(page.getByText(/Check the touch composer tests/)).toBeVisible();
  await page.getByRole("button", { name: "Use suggested prompt" }).click();
  await expect.element(editor).toHaveTextContent("Check the touch composer tests");
});

it("pastes oversized local files as path chips in full access and keeps the limit error otherwise", async () => {
  const thread = threadWithHistory("oversized-local-paste", 1);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const editor = page.getByRole("textbox", { name: `Message ${thread.title}`, exact: true });
  await userEvent.click(editor);
  await insertText("extract this OLD please");
  await userEvent.keyboard(
    "{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{Shift>}{ArrowLeft}{ArrowLeft}{ArrowLeft}{/Shift}",
  );

  const archive = new File(["x"], "Fight Night Round 3 (USA).7z", {
    type: "application/x-7z-compressed",
  });
  Object.defineProperty(archive, "size", { value: 51 * 1024 * 1024 });
  const dispatchFilePaste = (files: File[]) => {
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: {
        types: ["Files", "text/plain"],
        files,
        items: files.map((file) => ({
          kind: "file",
          type: file.type,
          getAsFile: () => file,
          webkitGetAsEntry: () => ({ isDirectory: false }),
        })),
        getData: (format: string) =>
          format === "text/plain" ? files.map((file) => file.name).join("\n") : "",
      },
    });
    editor.element().dispatchEvent(event);
  };

  {
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [],
      getPathForFile: (file: File) => `/tmp/${file.name}`,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([archive]);
    });
  }

  await expect
    .element(page.getByRole("button", { name: "Preview /tmp/Fight Night Round 3 (USA).7z" }))
    .toBeVisible();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "message.dispatch",
        text: "extract this [Fight Night Round 3 (USA).7z](/tmp/Fight%20Night%20Round%203%20%28USA%29.7z) please",
      }),
    ),
  );

  // Mixed ordinary-file + oversized local paste mid-prompt keeps both chips together at the caret.
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  await userEvent.click(editor);
  await insertText("check this please");
  await userEvent.keyboard("{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}");
  const note = new File(["hello"], "note.txt", { type: "text/plain" });
  {
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [],
      getPathForFile: (file: File) => `/tmp/${file.name}`,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([note, archive]);
    });
  }
  await vi.waitFor(() =>
    expect(readComposerDraftPrompt(threadRef)).toMatch(
      /^check this \[note\.txt\]\(t3-context:\/\/v1\/file\/[^)]+\) \[Fight Night Round 3 \(USA\)\.7z\]\(\/tmp\/Fight%20Night%20Round%203%20%28USA%29\.7z\) please$/,
    ),
  );
  await act(() => {
    useComposerDraftStore.getState().clearComposerContent(threadRef);
  });

  // On a WSL local backend, Windows paths convert before insertion.
  {
    const toLocalBackendPath = vi.fn(async (_backendId: string, windowsPath: string) =>
      windowsPath.replace(/^C:\\Users\\test\\/, "/mnt/c/Users/test/").replaceAll("\\", "/"),
    );
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [{ id: "primary", runningDistro: "Ubuntu" }],
      getPathForFile: (file: File) => `C:\\Users\\test\\${file.name}`,
      toLocalBackendPath,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([archive]);
    });
    expect(toLocalBackendPath).toHaveBeenCalledWith(
      "primary",
      "C:\\Users\\test\\Fight Night Round 3 (USA).7z",
    );
    await expect
      .element(
        page.getByRole("button", {
          name: "Preview /mnt/c/Users/test/Fight Night Round 3 (USA).7z",
        }),
      )
      .toBeVisible();
  }

  // Outside full access, the same local file still hits the attachment size limit error.
  await act(() => {
    useComposerDraftStore.getState().clearComposerContent(threadRef);
    useComposerDraftStore.getState().setRuntimeMode(threadRef, "approval-required");
  });
  {
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [],
      getPathForFile: (file: File) => `/tmp/${file.name}`,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([archive]);
    });
  }
  await expect.element(page.getByText(/exceeds the .* attachment limit\./)).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Preview /tmp/Fight Night Round 3 (USA).7z" }))
    .not.toBeInTheDocument();
});

it("a slow Wayland paste stays ahead of later typing and is not left out of a send", async () => {
  const thread = threadWithHistory("slow-wayland-paste", 1);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  using _uploads = acceptAttachmentUploads();
  const clipboard = Promise.withResolvers<ClipboardItem[]>();
  using _read = vi.spyOn(navigator.clipboard, "read").mockReturnValue(clipboard.promise);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const editor = page.getByRole("textbox", { name: `Message ${thread.title}`, exact: true });
  await userEvent.click(editor);
  let takeClipboardFiles = async (_inputId: string): Promise<boolean[]> => [];
  using _bridge = stubGlobal("desktopBridge", {
    getLocalEnvironmentEnabled: () => true,
    getLocalEnvironmentBootstraps: () => [],
    getWindowZoomFactor: () => 1,
    takeClipboardFiles: (inputId: string) => takeClipboardFiles(inputId),
  });

  await userEvent.keyboard("{Control>}v{/Control}");
  await insertText(" world");
  await userEvent.keyboard("{Enter}");
  await expect.element(editor).toHaveTextContent("world");

  clipboard.resolve([
    new ClipboardItem({ "text/plain": new Blob(["hello"], { type: "text/plain" }) }),
  ]);
  await expect.element(editor).toHaveTextContent("hello world");
  await insertText("!");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ type: "message.dispatch", text: "hello world!" }),
    ),
  );

  const copied = Promise.withResolvers<void>();
  takeClipboardFiles = async (inputId) => {
    await copied.promise;
    const files = new DataTransfer();
    files.items.add(new File(["notes"], "notes.txt", { type: "text/plain" }));
    (document.getElementById(inputId) as HTMLInputElement).files = files.files;
    return [false];
  };
  await userEvent.keyboard("{Control>}v{/Control}");
  await insertText("?");
  copied.resolve();
  await vi.waitFor(() => expect(editor.element().textContent).toMatch(/notes\.txt[^]*\?/));
});

it("opening the right panel keeps the chat on screen", async () => {
  const thread = threadWithHistory("thread-panel", 1);
  using _environment = installFakeEnvironment([thread]);
  await page.viewport(1400, 900);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();

  act(() => useRightPanelStore.getState().open(scopeThreadRef(ENVIRONMENT_ID, thread.id), "diff"));

  // The chat once rendered forever here, and the app's error screen replaced both.
  await vi.waitFor(() =>
    expect(document.querySelector("[data-active-tab='true']")).toHaveTextContent("Diff"),
  );
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
});

it("leaves a deleted thread's link when the environment has no other threads", async () => {
  const deleted = { ...threadWithHistory("thread-deleted", 1), deleted: true as const };
  using _environment = installFakeEnvironment([deleted]);
  await page.viewport(1400, 900);
  const deletedPath = `/${ENVIRONMENT_ID}/${deleted.id}`;
  const leftDeletedThread = Promise.withResolvers<string>();
  await using _app = await openApp(deletedPath, ({ history }) => {
    const unsubscribe = history.subscribe(() => {
      if (history.location.pathname === deletedPath) return;
      unsubscribe();
      leftDeletedThread.resolve(history.location.pathname);
    });
  });

  expect(await leftDeletedThread.promise).toBe("/");
});

it("a delegated thread names its source by the environment's current name in both places", async () => {
  // The source was renamed after it delegated, and this client is connected to it.
  const delegated = {
    ...threadWithHistory("thread-delegated", 1),
    linkOrigin: { sessionId: "session-source", label: "T3 Code · old-name", access: "full-access" },
    delegatedFrom: {
      environmentId: ENVIRONMENT_ID,
      threadId: ThreadId.make("parent"),
      title: "Parent",
    },
  } as const;
  using _environment = installFakeEnvironment([delegated]);
  await page.viewport(1400, 900);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${delegated.id}`);

  await expect.element(page.getByText("Subagent of")).toBeVisible();
  await expect
    .element(page.getByText(/^From /), { timeout: 5_000 })
    .toHaveTextContent("From Render scenarios");
});

it.each([
  ["its file finishes uploading", true],
  ["the thread's earlier command is answered", false],
])("a sent message keeps its prompt in the saved draft until %s", async (_until, hasFile) => {
  const thread = threadWithHistory(hasFile ? "thread-56383" : "thread-behind-command", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: (command) => command.type === "thread.visit",
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  using _mint = answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () =>
    Effect.succeed({ attachmentId: "upload-1", relativeUrl: "/upload", expiresAt: 0 }),
  );
  // The upload never finishes, as on a slow link when the page reloads.
  using _send = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(() => {});
  const editor = page.getByTestId("composer-editor");
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await userEvent.click(editor);
  if (hasFile) {
    const input = document.querySelector<HTMLInputElement>(
      'form[data-chat-composer-form] input[type="file"]',
    );
    input!.addEventListener("click", (event) => event.preventDefault(), { once: true });
    await page.getByRole("button", { name: "Attach files" }).click();
    const files = new DataTransfer();
    files.items.add(new File(["step 1 took 9s\n"], "build.log", { type: "text/plain" }));
    input!.files = files.files;
    input!.dispatchEvent(new Event("change", { bubbles: true }));
    await expect.element(page.getByText("build.log").first()).toBeVisible();
    await userEvent.click(editor);
  }
  await insertText("Summarise the slowest steps");
  await userEvent.keyboard("{Enter}");
  // The composer is empty again; a reload must still bring back the unsent prompt.
  await vi.waitFor(() => expect(readComposerDraftPrompt(threadRef)).toBe(""));
  expect(dispatchedCommands().map((sent) => sent.type)).not.toContain("message.dispatch");
  window.dispatchEvent(new Event("beforeunload"));
  await useComposerDraftStore.persist.rehydrate();
  expect(readComposerDraftPrompt(threadRef)).toContain("Summarise the slowest steps");
});

function threadWithTwoQuestions(id: string) {
  const history = threadWithHistory(id, 1);
  const at = history.runs[0]!.requestedAt;
  const requestId = RuntimeRequestId.make(`${id}-request`);
  const question = (id: string) => ({
    id,
    header: id,
    question: `Which ${id}?`,
    options: [{ label: "Default", description: "Keep it" }],
    multiSelect: false,
  });
  return {
    ...history,
    items: [
      ...history.items,
      {
        id: TurnItemId.make(`${id}-question`),
        threadId: history.id,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 2,
        status: "completed" as const,
        title: null,
        startedAt: at,
        completedAt: at,
        updatedAt: at,
        type: "user_input_request" as const,
        requestId,
        questions: [question("name"), question("color")],
      },
    ],
    runtimeRequests: [
      {
        id: requestId,
        nodeId: NodeId.make(`${id}-node`),
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "user_input" as const,
        status: "pending" as const,
        responseCapability: { type: "message" as const },
        createdAt: at,
        resolvedAt: null,
      },
    ],
  };
}

it("keeps picker files out of a different answer", async () => {
  const thread = threadWithTwoQuestions("attachment-picker-question");
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  using _uploads = acceptAttachmentUploads();
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText("Which name?").first()).toBeVisible();

  const picker = page
    .getByTestId("composer-editor")
    .element()
    .closest("form")!
    .querySelector<HTMLInputElement>('input[type="file"]')!;
  const openPicker = vi.fn((event: Event) => event.preventDefault());
  picker.addEventListener("click", openPicker);
  const pickFile = (name: string) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([name], name, { type: "text/plain" }));
    picker.files = transfer.files;
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const attach = async () => {
    const previousCount = openPicker.mock.calls.length;
    await page.getByRole("button", { name: /^Attach/ }).click();
    if (openPicker.mock.calls.length === previousCount) {
      await page.getByRole("menuitem", { name: "Files…" }).click();
    }
    expect(openPicker).toHaveBeenCalledTimes(previousCount + 1);
  };

  await attach();
  await page.getByText("Default", { exact: true }).last().click();
  await expect.element(page.getByText("Which color?").first()).toBeVisible();
  pickFile("belongs-to-name.txt");

  await attach();
  pickFile("belongs-to-color.txt");
  await expect
    .element(page.getByRole("button", { name: "Remove belongs-to-color.txt" }))
    .toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Remove belongs-to-name.txt" }))
    .not.toBeInTheDocument();
});

// regression: #66795 leaving before the transcript kept a dictated answer from being sent
it("sends a dictated answer after the user leaves its thread, but not after they change question", async () => {
  await page.viewport(1400, 900);
  const asking = threadWithTwoQuestions("dictated-answer");
  const other = threadWithHistory("dictated-answer-other", 1);
  using _environment = installFakeEnvironment([asking, other], {
    acceptCommands: true,
    cloudVoiceTranscription: true,
  });
  chooseAudioDestination({ kind: "cloud", provider: "openai", environmentId: ENVIRONMENT_ID });
  using _destination = { [Symbol.dispose]: () => chooseAudioDestination(null) };
  await using app = await openApp(`/${ENVIRONMENT_ID}/${asking.id}`);
  const dictateAndSend = async (button: RegExp) => {
    const transcript = Promise.withResolvers<string>();
    dictation.transcript = transcript.promise;
    await userEvent.click(page.getByRole("button", { name: /voice input/i }));
    await expect.element(page.getByRole("button", { name: "Stop voice input" })).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: button }).last());
    return transcript.resolve;
  };
  const open = async (thread: typeof other) => {
    await app.router.navigate({ to: `/${ENVIRONMENT_ID}/${thread.id}` });
    await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  };
  const editor = page.getByTestId("composer-editor");
  const answers = () =>
    dispatchedCommands().flatMap((command) => ("answers" in command ? [command.answers] : []));

  await expect.element(page.getByText("Which name?").first()).toBeVisible();
  const finishName = await dictateAndSend(/^Next/);
  await open(other);
  const transcribing = page.getByRole("status", { name: "Transcribing…" });
  await expect.element(transcribing).toBeVisible();
  finishName("Harbor");
  await expect.element(transcribing).not.toBeInTheDocument();
  await open(asking);
  await expect.element(page.getByText("Which color?").first()).toBeVisible();

  const finishColor = await dictateAndSend(/^Submit/);
  await userEvent.click(page.getByRole("button", { name: /^Previous/ }).last());
  await expect.element(editor).toHaveTextContent("Harbor");
  finishColor("Blue");
  await expect.element(transcribing).not.toBeInTheDocument();
  await userEvent.click(page.getByRole("button", { name: /^Next/ }).last());
  await expect.element(editor).toHaveTextContent("Blue");
  expect(answers()).toEqual([]);

  const finishShade = await dictateAndSend(/^Submit/);
  await open(other);
  finishShade("or green");
  await vi.waitFor(() => expect(answers()).toEqual([{ name: "Harbor", color: "Blue or green" }]));
});

it("recovers a saved voice recording from IndexedDB when reloaded mid-upload", async () => {
  const thread = threadWithHistory("thread-voice-reload", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  const recording = new File([new Uint8Array(32_044)], "recording-1700000000000.wav", {
    type: "audio/wav",
  });
  saveVoiceRecording(recording);
  using _cleanup = { [Symbol.dispose]: () => forgetVoiceRecording(recording.name) };
  await vi.waitFor(async () =>
    expect(
      await readVoiceRecording({ name: recording.name, sizeBytes: recording.size }),
    ).not.toBeNull(),
  );

  useComposerDraftStore.getState().addFiles(threadRef, [
    {
      type: "file",
      id: "voice-reload-1",
      name: recording.name,
      mimeType: "audio/wav",
      sizeBytes: recording.size,
      file: recording,
    },
  ]);
  window.dispatchEvent(new Event("beforeunload"));
  await useComposerDraftStore.persist.rehydrate();
  const hydrated = useComposerDraftStore.getState().getComposerDraft(threadRef)?.files[0];
  expect(hydrated && composerFileNeedsReattach(hydrated)).toBe(true);

  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  using _uploads = acceptAttachmentUploads();
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  await vi.waitFor(() => {
    const recovered = useComposerDraftStore.getState().getComposerDraft(threadRef)?.files[0];
    expect(recovered?.file).toBeInstanceOf(File);
    expect(recovered?.uploadedAttachmentId).toBe("upload-1");
  });
  await expect.element(page.getByText("Attach again")).not.toBeInTheDocument();
});

// regression: #57058 clicking the open thread's sidebar row again left focus on the row
it("clicking the open thread's sidebar row again keeps the composer ready to type", async () => {
  await page.viewport(1400, 900);
  const alpha = threadWithHistory("refocus-alpha", 1);
  const beta = threadWithHistory("refocus-beta", 1);
  using _environment = installFakeEnvironment([alpha, beta]);
  await using app = await openApp(`/${ENVIRONMENT_ID}/${alpha.id}`);
  const betaKey = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, beta.id));
  const betaRow = page.elementLocator(
    await vi.waitFor(() => {
      const row = document.querySelector<HTMLElement>(
        `[role="button"][data-sidebar-row="${betaKey}"]`,
      );
      expect(row).not.toBeNull();
      return row!;
    }),
  );
  await expect.element(betaRow).toBeVisible();

  await userEvent.click(betaRow);
  await vi.waitFor(() => expect(app.router.state.location.pathname).toContain(beta.id));
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveFocus();

  await userEvent.click(betaRow);
  await expect.element(editor).toHaveFocus();
});

it("F2 right after clicking the open thread's sidebar row still starts its rename", async () => {
  await page.viewport(1400, 900);
  const alpha = threadWithHistory("rename-alpha", 1);
  const beta = threadWithHistory("rename-beta", 1);
  using _environment = installFakeEnvironment([alpha, beta]);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${beta.id}`);
  const betaKey = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, beta.id));
  const betaRow = page.elementLocator(
    await vi.waitFor(() => {
      const row = document.querySelector<HTMLElement>(
        `[role="button"][data-sidebar-row="${betaKey}"]`,
      );
      expect(row).not.toBeNull();
      return row!;
    }),
  );
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveFocus();

  await userEvent.click(betaRow);
  await expect.element(editor).toHaveFocus();
  const focusedKeys: string[] = [];
  const recordKey = (event: Event) => {
    if (event instanceof KeyboardEvent) focusedKeys.push(event.key);
  };
  editor.element().addEventListener("keydown", recordKey);
  await userEvent.keyboard("{F2}");
  editor.element().removeEventListener("keydown", recordKey);
  await vi.waitFor(() =>
    expect(document.querySelector(`[data-sidebar-row="${betaKey}"] input`)).toHaveFocus(),
  );
  // The focused surface (a terminal, when one has focus) must not also receive the F2.
  expect(focusedKeys).toEqual([]);
});

it("a confirmed sidebar rename shows the new title while the server is saving it", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("rename-pending", 1);
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: (command) => command.type === "thread.metadata.update",
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const threadKey = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, thread.id));
  const row = await vi.waitFor(() => {
    const element = document.querySelector<HTMLElement>(
      `[role="button"][data-sidebar-row="${threadKey}"]`,
    );
    expect(element).not.toBeNull();
    return element!;
  });
  await userEvent.click(page.elementLocator(row));
  await userEvent.keyboard("{F2}");
  const input = await vi.waitFor(() => {
    const element = document.querySelector<HTMLInputElement>(
      `[data-sidebar-row="${threadKey}"] input`,
    );
    expect(element).toHaveFocus();
    return element!;
  });
  await userEvent.fill(page.elementLocator(input), "Deployment tasks");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands().map((command) => command.type)).toContain("thread.metadata.update"),
  );

  await vi.waitFor(() =>
    expect(document.querySelector(`[data-sidebar-row="${threadKey}"] input`)).toBeNull(),
  );
  expect(document.querySelector(`[data-sidebar-row="${threadKey}"]`)?.textContent).toContain(
    "Deployment tasks",
  );
  expect(document.querySelector(`[data-sidebar-row="${threadKey}"]`)?.textContent).not.toContain(
    thread.title,
  );
});

it("/fork in an embedded side chat forks from its last completed response", async () => {
  await page.viewport(1400, 900);
  const parent = threadWithHistory("parent-fork", 1);
  const sideChat = { ...threadWithHistory("side-fork", 1), sideChatOf: parent.id };
  const parentRef = scopeThreadRef(ENVIRONMENT_ID, parent.id);
  const sideChatRef = scopeThreadRef(ENVIRONMENT_ID, sideChat.id);
  using _environment = installFakeEnvironment([parent, sideChat], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${parent.id}`);
  await expect.element(page.getByText(`Answer 0 for ${parent.id}.`)).toBeVisible();
  act(() => useRightPanelStore.getState().openThread(parentRef, sideChat.id));
  await expect.element(page.getByText(`Answer 0 for ${sideChat.id}.`)).toBeVisible();

  const sideEditor = page.getByTestId("side-thread-pane").getByTestId("composer-editor");
  await userEvent.click(sideEditor);
  await insertText("/fork");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => {
    expect(
      dispatchedCommands().find((command) => command.type === "thread.fork"),
      "side chat /fork dispatches thread.fork",
    ).toEqual(
      expect.objectContaining({
        sourceThreadId: sideChat.id,
        sourcePoint: { type: "run", runId: sideChat.runs[0]!.id },
      }),
    );
  });
  await expect
    .element(page.getByRole("textbox", { name: `Message ${sideChat.title} fork`, exact: true }))
    .toBeVisible();
  expect(readComposerDraftPrompt(sideChatRef)).toBe("");
});

it("a model picked for an existing thread reaches the server before any message is sent", async () => {
  const stored = {
    instanceId: ProviderInstanceId.make("codex"),
    model: "gpt-5.4",
    options: [{ id: "reasoningEffort", value: "high" }],
  };
  const thread = { ...threadWithHistory("thread-model-pick", 1), modelSelection: stored };
  const aliasThread = {
    ...threadWithHistory("thread-model-alias", 1),
    modelSelection: { ...stored, model: "gpt-5-codex" },
  };
  using _environment = installFakeEnvironment([thread, aliasThread], { acceptCommands: true });
  await using app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText("Answer 0 for thread-model-pick.")).toBeVisible();

  const modelSets = () =>
    dispatchedCommands().filter((command) => command.type === "thread.model-selection.set");

  await page.getByRole("button", { name: /^GPT-5\.4(,|$)/ }).click();
  await page.getByRole("option", { name: /GPT-5\.5/ }).click();
  await vi.waitFor(() =>
    expect(modelSets()).toEqual([
      expect.objectContaining({
        threadId: thread.id,
        modelSelection: { instanceId: "codex", model: "gpt-5.5" },
      }),
    ]),
  );

  // A thread stored under an alias keeps its options when its canonical model is picked.
  await userEvent.keyboard("{Escape}");
  await app.router.navigate({ href: `/${ENVIRONMENT_ID}/${aliasThread.id}` });
  await expect.element(page.getByText("Answer 0 for thread-model-alias.")).toBeVisible();
  await page.getByRole("button", { name: /^GPT-5\.4(,|$)/ }).click();
  await page.getByRole("option", { name: /GPT-5\.4/ }).click();
  await vi.waitFor(() =>
    expect(modelSets().at(-1)).toEqual(
      expect.objectContaining({ threadId: aliasThread.id, modelSelection: stored }),
    ),
  );
});

const CLAUDE = ProviderInstanceId.make("claudeAgent");
const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");

/** A Claude thread whose 250k-token context went cold long ago, with its native thread kept for handoff. */
function coldClaudeThread(threadId = "thread-claude") {
  const thread = threadWithHistory(threadId, 3, {
    instanceId: CLAUDE,
    model: "claude-opus-4-6",
  });
  const at = DateTime.makeUnsafe("2026-03-17T19:12:28.000Z");
  const providerThread: OrchestrationV2ProviderThread = {
    id: ProviderThreadId.make("provider-thread-claude"),
    driver: CLAUDE_DRIVER,
    providerInstanceId: CLAUDE,
    providerSessionId: null,
    appThreadId: thread.id,
    ownerNodeId: null,
    nativeThreadRef: { driver: CLAUDE_DRIVER, nativeId: "native-claude", strength: "strong" },
    nativeConversationHeadRef: null,
    status: "idle",
    firstRunOrdinal: 1,
    lastRunOrdinal: 3,
    handoffIds: [],
    forkedFrom: null,
    pendingBackgroundTasks: [],
    contextUsage: { usedTokens: 250_000, maxTokens: 1_000_000 },
    nativeMetadata: null,
    goal: null,
    createdAt: at,
    updatedAt: at,
  };
  return { ...thread, providerThreads: [providerThread] };
}

function openTabsApp(path: string) {
  return openApp(path, () => {
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      windowLayout: "tabs",
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
  });
}

it.each([
  { name: "draft", terminalId: null, expected: "draft" },
  { name: "terminal tab", terminalId: "terminal-startup", expected: "draft", tabName: "Terminal" },
  {
    name: "native tab",
    terminalId: "native-codex-a23c32d7-a8a0-40f2-b453-bfb5c615335d",
    expected: "draft",
    tabName: "Codex",
  },
  { name: "a missing active tab", terminalId: null, missing: true, expected: "remembered" },
  { name: "a missing draft", terminalId: null, missingDraft: true, expected: "remembered" },
  {
    name: "a missing active tab and remembered chat",
    terminalId: null,
    missing: true,
    missingRemembered: true,
    expected: "home",
  },
  { name: "a saved chat", terminalId: null, savedChat: true, expected: "other chat" },
  { name: "an explicit address", terminalId: null, explicit: true, expected: "other chat" },
  { name: "classic layout", terminalId: null, classic: true, expected: "remembered" },
])("opens the right page at startup with $name", async (scenario) => {
  await page.viewport(1400, 900);
  const remembered = threadWithHistory("remembered-at-startup", 1);
  const explicit = threadWithHistory("explicit-at-startup", 1);
  const otherProject = scopeProjectRef(ENVIRONMENT_ID, ProjectId.make("startup-space"));
  using _environment = installFakeEnvironment(
    scenario.missingRemembered ? [] : [remembered, explicit],
    { extraProjects: [{ id: otherProject.projectId, title: "startup-space" }] },
  );
  const rememberedRef = scopeThreadRef(
    ENVIRONMENT_ID,
    scenario.missingRemembered ? ThreadId.make("missing-chat") : remembered.id,
  );
  const rememberedPath = `/${ENVIRONMENT_ID}/${rememberedRef.threadId}`;
  const explicitPath = `/${ENVIRONMENT_ID}/${explicit.id}`;
  const draftId = DraftId.make("active-at-startup");
  const draftRef = scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("draft-thread-at-startup"));
  if (!scenario.missingDraft) {
    useComposerDraftStore
      .getState()
      .setProjectDraftThreadId(otherProject, draftId, { threadId: draftRef.threadId });
    window.dispatchEvent(new Event("beforeunload"));
    await useComposerDraftStore.persist.rehydrate();
  }
  const store = createWorkspaceLayoutStore(localStorage);
  store.getState().initialize([]);
  store.getState().updateLayout(() => {
    const withChat = openWorkspaceTab(
      EMPTY_WORKSPACE_LAYOUT,
      scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID),
      rememberedRef,
    );
    if (scenario.savedChat) {
      return openWorkspaceTab(
        withChat,
        scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID),
        scopeThreadRef(ENVIRONMENT_ID, explicit.id),
      );
    }
    const layout = scenario.terminalId
      ? openWorkspaceTerminalTab(withChat, otherProject, draftRef, scenario.terminalId, draftId)
      : openWorkspaceTab(withChat, otherProject, draftRef, draftId);
    if (!scenario.missing) return layout;
    return {
      ...layout,
      spaces: layout.spaces.map((space) =>
        space.project.projectId === otherProject.projectId
          ? { ...space, activeTab: "missing-tab" }
          : space,
      ),
    };
  });
  workspaceLayoutStore.setState(workspaceLayoutStore.getInitialState());
  const rememberedKey = "t3code:last-open-thread";
  localStorage.setItem(rememberedKey, JSON.stringify(rememberedRef));
  let stopTracking: (() => void) | undefined;
  using _cleanup = {
    [Symbol.dispose]: () => {
      stopTracking?.();
      useComposerDraftStore.getState().clearDraftThread(draftId);
      localStorage.removeItem(rememberedKey);
      localStorage.removeItem(WORKSPACE_LAYOUT_STORAGE_KEY);
      workspaceLayoutStore.setState(workspaceLayoutStore.getInitialState());
    },
  };
  await using app = await openApp(scenario.explicit ? explicitPath : "/", (router) => {
    stopTracking = startMainAppLocationTracking(router, { rememberThread: true });
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      windowLayout: scenario.classic ? "classic" : "tabs",
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
  });

  if (scenario.expected === "home") {
    await expect.element(page.getByTestId("composer-editor")).toBeVisible();
    expect(app.router.state.location.pathname).toMatch(/^\/draft\//);
    expect(app.router.state.location.pathname).not.toBe(`/draft/${draftId}`);
    return;
  }

  const expected =
    scenario.expected === "draft"
      ? `/draft/${draftId}`
      : scenario.expected === "other chat"
        ? explicitPath
        : rememberedPath;
  await expect.poll(() => app.router.state.location.pathname).toBe(expected);
  if (scenario.expected === "draft") {
    await expect
      .element(
        page.getByRole("tablist", { name: "Workspace tabs" }).getByRole("tab", {
          selected: true,
          name: scenario.tabName ?? "New chat",
          exact: true,
        }),
      )
      .toBeVisible();
  }
});

it.each([
  ["model", [CODEX_PROVIDER]],
  ["provider", []],
] as const)("keeps an old transcript readable when its %s is gone", async (kind, providers) => {
  const thread = threadWithHistory(`old-${kind}`, 1, {
    instanceId: ProviderInstanceId.make("codex"),
    model: "gpt-4-retired",
  });
  using _environment = installFakeEnvironment([thread], { providers });
  await page.viewport(1400, 900);
  await using _app = await openTabsApp(`/${ENVIRONMENT_ID}/${thread.id}`);

  await expect.element(page.getByText(`Answer 0 for old-${kind}.`, { exact: true })).toBeVisible();
  await expect
    .element(
      page.getByText(
        kind === "model"
          ? "Codex does not list gpt-4-retired. Choose another model."
          : "Provider unavailable",
        { exact: true },
      ),
    )
    .toBeVisible();
});

it("explains why a chat on a removed machine cannot open", async () => {
  using _environment = installFakeEnvironment([threadWithHistory("local-chat", 1)]);
  await using _app = await openTabsApp("/removed-machine/old-chat");
  await expect.element(page.getByText("Chat unavailable", { exact: true })).toBeVisible();
  await expect.element(page.getByRole("link", { name: "Open Computers" })).toBeVisible();
});

it("opens Check & search beside chat from the workspace header", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("workspace-check-search", 1);
  using _environment = installFakeEnvironment([thread]);
  let indexed = false;
  using _index = answerRpc(WS_METHODS.foxdbIndexProject, () => {
    indexed = true;
    return Effect.void;
  });
  const result: FoxReadyResult = {
    version: 1,
    state: "blocked",
    branch: "update-checkout",
    head: "b".repeat(40),
    tree: null,
    dirty: true,
    base: "a".repeat(40),
    baseRef: "main",
    callers: {
      status: "failed",
      changed: 1,
      untouched: 1,
      guessed: 0,
      rows: [
        {
          path: "src/cart.ts",
          file: "src/cart.ts",
          line: 8,
          caller: "checkout",
          targets: ["total"],
        },
      ],
    },
    radar: { status: "passed", checkouts: 0, conflicts: 0, risks: 0, rows: [] },
    tests: { status: "passed", selected: 1, certain: 1, complete: true, at: null },
    notes: { status: "passed", stale: 0, rows: [] },
    next: [],
    coverage: { complete: true, notes: [] },
  };
  using _ready = answerRpc(WS_METHODS.foxReady, () =>
    indexed ? Effect.succeed(result) : Effect.fail(new FoxError({ reason: "unindexed" })),
  );
  await using _app = await openTabsApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const headerButton = page
    .elementLocator(document.querySelector(".workspace-titlebar")!)
    .getByRole("button", { name: "Check & search", exact: true });
  const pane = page.getByRole("region", { name: "Panel", exact: true });
  await expect.element(headerButton, { timeout: 8_000 }).toBeVisible();
  await headerButton.click();
  await expect.element(pane).toBeVisible();
  await expect.element(pane.getByText("Panel", { exact: true })).not.toBeInTheDocument();
  await expect
    .element(pane.getByRole("button", { name: "Check & search", exact: true }))
    .toBeVisible();
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  await expect.element(headerButton).toHaveAttribute("aria-pressed", "true");
  await expect.element(pane.getByText("Not indexed.", { exact: true })).toBeVisible();
  for (const surface of [
    document.querySelector("[data-chat-header]"),
    document.querySelector("[data-chat-composer-stack]"),
    pane.element(),
  ]) {
    expect(surface).not.toBeNull();
    expect(layoutIssues(surface!)).toEqual([]);
  }
  await pane.getByRole("button", { name: "Index", exact: true }).click();
  await expect.element(pane.getByText("checkout calls total", { exact: true })).toBeVisible();
  await pane.getByRole("button", { name: "Maximize panel" }).click();
  await expect.element(page.getByTestId("composer-editor")).not.toBeVisible();
  await pane.getByRole("button", { name: "Restore panel size" }).click();
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(pane).not.toBeInTheDocument();
  await headerButton.click();
  await headerButton.click();
  await expect.element(headerButton).toHaveAttribute("aria-pressed", "false");
  await expect.element(pane).not.toBeInTheDocument();
});

it("keeps thread details and archived settings readable and opens Appearance", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("details-layout", 1);
  using _environment = installFakeEnvironment([thread]);
  await using app = await openTabsApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const toggleDetails = page.getByRole("button", {
    name: "Chat details",
    exact: true,
  });
  await expect.element(toggleDetails).toBeVisible();
  if (toggleDetails.element().getAttribute("aria-expanded") !== "true") await toggleDetails.click();
  await expect.element(toggleDetails).toHaveAttribute("aria-expanded", "true");
  const card = () => document.querySelector("[data-thread-details-panel]");
  await expect.poll(card).not.toBeNull();
  await expect.poll(() => layoutIssues(card()!)).toEqual([]);

  await app.router.navigate({ to: "/settings/archived" });
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect.element(settings).toBeVisible();
  await expect.poll(() => layoutIssues(settings.element())).toEqual([]);

  await app.router.navigate({ to: "/settings/appearance" });
  await expect.element(settings.getByRole("heading", { name: "Typography" })).toBeVisible();
  await expect.element(settings.getByRole("combobox", { name: "Code colors" })).toBeVisible();
});

it("reopens a closed panel tab and presents it on request in a narrow workspace", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("workspace-reopen-panel", 1);
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openTabsApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const header = page
    .elementLocator(document.querySelector(".workspace-titlebar")!)
    .getByRole("button", { name: "Check & search", exact: true });
  const pane = page.getByRole("region", { name: "Panel", exact: true });
  await header.click();
  await pane.getByRole("button", { name: "Close Check & search", exact: true }).click();
  await expect.element(pane).not.toBeInTheDocument();
  await userEvent.keyboard("{ControlOrMeta>}{Shift>}t{/Shift}{/ControlOrMeta}");
  await expect.element(pane).toBeVisible();

  await page.viewport(700, 850);
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  await vi.waitFor(() => expect(workspacePane("beside")?.inert).toBe(true));
  await expect.element(header).toHaveAttribute("aria-pressed", "false");
  await header.click();
  await expect.element(page.getByRole("dialog", { name: "Workspace panel" })).toBeVisible();
  await expect.element(pane).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
});

it("reuses one workspace pane for shared panel requests", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("workspace-shared-panel", 1);
  const side = { ...threadWithHistory("workspace-shared-side", 1), sideChatOf: thread.id };
  const ref = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread, side]);
  await using _app = await openTabsApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const pane = page.getByRole("region", { name: "Panel", exact: true });
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  await expect.element(pane).not.toBeInTheDocument();
  const actions = useRightPanelStore.getState();
  const opens = {
    changes: () => actions.open(ref, "diff"),
    files: () => actions.open(ref, "files"),
    file: () => actions.openFile(ref, "README.md", 1),
    browser: () => actions.openBrowser(ref, null),
    device: () => actions.open(ref, "device"),
    terminal: () => actions.openTerminal(ref, "test-terminal"),
    pullRequests: () => actions.open(ref, "pull-requests"),
    pullRequest: () =>
      actions.openPullRequest(ref, { projectId: "project", repository: "team/repo", number: 1 }),
    issue: () =>
      actions.openIssue(ref, {
        projectId: "project",
        tracker: "github",
        scope: "team/repo",
        key: "1",
      }),
    helpers: () => actions.open(ref, "subagents"),
    sideChat: () => actions.openThread(ref, side.id),
    linkedThread: () =>
      actions.openLinkedThread(ref, {
        viaEnvironmentId: ENVIRONMENT_ID,
        environmentId: EnvironmentId.make("linked"),
        threadId: side.id,
        label: "Linked workspace",
        title: "Linked chat",
      }),
    fox: () => actions.open(ref, "fox"),
  };
  for (const [opener, open] of Object.entries(opens)) {
    await act(open);
    // Changes alone need no row of tabs, so that pane is named after them.
    const opened =
      opener === "changes" ? page.getByRole("region", { name: "Changes", exact: true }) : pane;
    expect.soft(opened.all(), opener).toHaveLength(1);
  }
  await expect.element(page.getByTestId("composer-editor").first()).toBeVisible();
  await pane.getByRole("button", { name: "Close pane" }).click();
  await expect.element(pane).not.toBeInTheDocument();
});

it("opens an answer file link and a palette command in the same workspace pane", async () => {
  await page.viewport(1400, 900);
  const history = threadWithHistory("workspace-panel-links", 1);
  const thread = {
    ...history,
    items: history.items.map((item) =>
      item.type === "assistant_message"
        ? { ...item, text: "[Open cart file](/workspace/render/src/cart.ts#L8)" }
        : item,
    ),
  };
  using _environment = installFakeEnvironment([thread]);
  const pane = page.getByRole("region", { name: "Panel", exact: true });
  const path = `/${ENVIRONMENT_ID}/${thread.id}`;
  {
    await using _app = await openTabsApp(path);
    await page.getByText("Open cart file", { exact: true }).click();
    await expect.element(pane, { timeout: 2_000 }).toBeVisible();
    await expect.element(pane.getByRole("button", { name: "cart.ts", exact: true })).toBeVisible();
    await userEvent.keyboard("{ControlOrMeta>}k{/ControlOrMeta}");
    await page.getByRole("dialog").getByRole("combobox").fill("Open Fox");
    await page.getByRole("option", { name: /^Open Fox/ }).click();
    await expect
      .element(pane.getByRole("button", { name: "Check & search", exact: true }))
      .toHaveAttribute("aria-pressed", "true");
    expect(pane.all()).toHaveLength(1);
  }

  workspaceLayoutStore.setState(workspaceLayoutStore.getInitialState());
  await useRightPanelStore.persist.rehydrate();
  await using _restored = await openApp(path, () =>
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    }),
  );
  await expect
    .element(pane.getByRole("button", { name: "Check & search", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
});

it("aligns the sidebar title controls with tabs shown", async () => {
  await page.viewport(1100, 780);
  const first = threadWithHistory("draft-layout", 1);
  using _environment = installFakeEnvironment([first], { acceptCommands: true });
  await using _app = await openTabsApp(`/${ENVIRONMENT_ID}/${first.id}`);
  await expect.element(page.getByRole("tab", { name: first.title })).toBeVisible();
  const toggle = page.getByRole("button", { name: "Toggle main sidebar" });
  const centerY = (element: Element) => {
    const rect = element.getBoundingClientRect();
    return rect.top + rect.height / 2;
  };
  expect(centerY(toggle.element())).toBeCloseTo(
    centerY(page.getByRole("link", { name: "Fox home" }).element()),
    0,
  );
});

it("fits a new chat at 1100 by 780", async () => {
  await page.viewport(1100, 780);
  const first = threadWithHistory("draft-height", 1);
  using _environment = installFakeEnvironment([first], { acceptCommands: true });
  await using _app = await openTabsApp(`/${ENVIRONMENT_ID}/${first.id}`);
  await expect.element(page.getByRole("tab", { name: first.title })).toBeVisible();
  await userEvent.keyboard("{ControlOrMeta>}t{/ControlOrMeta}");
  await expect
    .element(page.getByRole("tab", { name: "New chat", exact: true }))
    .toHaveAttribute("aria-selected", "true");
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  const column = document.querySelector<HTMLElement>("[data-chat-column]")!;
  const canvas = column.querySelector<HTMLElement>("[data-chat-canvas]")!;
  expect(column.scrollHeight).toBe(column.clientHeight);
  expect(canvas.scrollHeight).toBe(canvas.clientHeight);
  expect(document.documentElement.scrollHeight).toBe(document.documentElement.clientHeight);
  const titleRow = document.querySelector(".workspace-titlebar")!;
  expect(titleRow.querySelector("[data-chat-header] h2")).toHaveAccessibleName("New chat");
  expect(column.getBoundingClientRect().top).toBe(titleRow.getBoundingClientRect().bottom);
  const overlay = column.querySelector<HTMLElement>("[data-chat-composer-overlay]")!;
  expect(overlay.scrollHeight).toBe(overlay.clientHeight);
  await page.viewport(1100, 180);
  await vi.waitFor(() => expect(overlay.scrollHeight).toBeGreaterThan(overlay.clientHeight));
  expect(getComputedStyle(overlay).overflowY).toBe("auto");
});

it("does not make an empty server chat's outer column a scroll container", async () => {
  await page.viewport(1100, 780);
  const thread = threadWithHistory("empty-server-chat", 0);
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openTabsApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  const column = document.querySelector<HTMLElement>("[data-chat-column]")!;
  expect(getComputedStyle(column).overflowY).toBe("clip");
  expect(column.scrollHeight).toBe(column.clientHeight);
});

it("keeps the composer backdrop opaque and keeps the scroll button in the window, outside the content lane where it is wide", async () => {
  await page.viewport(1100, 780);
  const thread = threadWithHistory("scroll-layout", 24);
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openTabsApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const viewport = document.querySelector<HTMLElement>(".messages-timeline-scroll");
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  const timeline = viewport ?? document.querySelector<HTMLElement>(".messages-timeline-scroll")!;
  await vi.waitFor(() => expect(timeline.scrollTop).toBeGreaterThan(0));
  await userEvent.wheel(timeline, { delta: { x: 0, y: -650 } });
  const control = page.getByRole("button", { name: "Scroll to end", exact: true });
  await expect.element(control).toBeVisible();
  const button = control.element();
  const composer = document.querySelector<HTMLElement>("[data-chat-composer-main-surface]")!;
  const overlay = document.querySelector<HTMLElement>("[data-chat-composer-overlay]")!;
  const bounds = button.getBoundingClientRect();
  expect(bounds.width).toBeCloseTo(bounds.height, 0);
  expect(bounds.right).toBeLessThanOrEqual(overlay.getBoundingClientRect().right);
  expect(bounds.bottom).toBeLessThanOrEqual(composer.getBoundingClientRect().top);
  expect(getComputedStyle(button).backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
  expect(getComputedStyle(overlay).backgroundColor).toBe(
    getComputedStyle(
      overlay.closest("[data-chat-canvas]")!.querySelector("[data-workspace-area=conversation]")!,
    ).backgroundColor,
  );

  await page.viewport(1600, 780);
  await userEvent.wheel(timeline, { delta: { x: 0, y: -650 } });
  await expect.element(control).toBeVisible();
  expect(control.element().getBoundingClientRect().left).toBeGreaterThanOrEqual(
    composer.getBoundingClientRect().right,
  );
});
it("splits an empty chat without a scrollbar and closes the split with Escape", async () => {
  await page.viewport(1400, 900);
  const first = threadWithHistory("draft-split", 1);
  using _environment = installFakeEnvironment([first], { acceptCommands: true });
  await using _app = await openTabsApp(`/${ENVIRONMENT_ID}/${first.id}`);
  await expect.element(page.getByRole("tab", { name: first.title })).toBeVisible();
  await userEvent.keyboard("{ControlOrMeta>}t{/ControlOrMeta}");
  await expect
    .element(page.getByRole("tab", { name: "New chat", exact: true }))
    .toHaveAttribute("aria-selected", "true");
  const column = document.querySelector("[data-chat-column]")!;
  expect(getComputedStyle(column).overflowY).toBe("clip");
  await page.getByRole("button", { name: "Split", exact: true }).click();
  await page.getByRole("menuitemcheckbox", { name: "Files", exact: true }).click();
  await expect.element(page.getByRole("region", { name: "Files" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("region", { name: "Files" })).not.toBeInTheDocument();
});

it("shows returned turns once between earlier and later Fox turns after reload", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("return-order", 4);
  const positioned = thread.items.map((item, index) => ({
    ...item,
    ordinal: (Math.floor(index / 2) + 1) * 1_000_000 + (index % 2),
  }));
  const native = threadWithHistory("terminal", 2).items.map((item, index) => ({
    ...item,
    id: TurnItemId.make(`native-return:browser:${index}`),
    threadId: thread.id,
    runId: null,
    ordinal: 3_000_002 + index,
  }));
  const populated = {
    ...thread,
    items: [...positioned.slice(0, 6), ...native, ...positioned.slice(6)],
  };
  const prompts = [
    "return-order: question 0",
    "return-order: question 1",
    "return-order: question 2",
    "terminal: question 0",
    "terminal: question 1",
    "return-order: question 3",
  ];
  using _environment = installFakeEnvironment([populated]);
  for (const mode of ["initial", "reload"]) {
    await using _app = await openTabsApp(`/${ENVIRONMENT_ID}/${thread.id}`);
    const chat = page.getByRole("region", { name: "Chat", exact: true });
    await expect.element(chat.getByText(prompts.at(-1)!, { exact: true })).toBeVisible();
    const rows = prompts.map((text) => chat.getByText(text, { exact: true }));
    for (const row of rows) await expect.poll(() => row.all().length).toBe(1);
    expect(
      rows.every(
        (row, index) =>
          index === 0 ||
          Boolean(
            rows[index - 1]!.element().compareDocumentPosition(row.element()) &
            Node.DOCUMENT_POSITION_FOLLOWING,
          ),
      ),
      mode,
    ).toBe(true);
  }
});

it("offers installed DeepSeek as a chat before provider setup", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("workspace-deepseek", 1);
  using _environment = installFakeEnvironment([thread], {
    nativeTerminalAgents: [],
    dshInstalled: true,
  });
  const saved = vi.fn(() =>
    Effect.succeed({
      instanceId: ProviderInstanceId.make("dsh"),
      noCredit: false,
    }),
  );
  using _save = answerRpc(WS_METHODS.serverSaveDsh, saved);
  const refresh = vi.fn(() =>
    Effect.succeed({
      providers: [
        {
          ...CODEX_PROVIDER,
          instanceId: "dsh",
          driver: "acpRegistry",
          vendor: "dsh",
          models: [
            { slug: "deepseek-chat", name: "DeepSeek", isCustom: false, capabilities: null },
          ],
        },
      ],
    }),
  );
  using _refresh = answerRpc(WS_METHODS.serverRefreshProviders, refresh);
  await using _app = await openTabsApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await page.getByRole("button", { name: "New tab", exact: true }).click();
  await page.getByRole("menuitem", { name: "DeepSeek", exact: true }).click();
  await expect
    .element(page.getByRole("tab", { name: "New chat", exact: true }))
    .toHaveAttribute("aria-selected", "true");
  expect(saved).toHaveBeenCalledTimes(1);
  expect(refresh).toHaveBeenCalledWith(
    expect.objectContaining({ instanceId: "dsh" }),
    ENVIRONMENT_ID,
  );
});

// oxlint-disable-next-line t3code/no-test-timeout-or-unreasoned-skip -- Passed in 21.4s in the isolated browser run.
it("opens an installed native agent in its own full-size terminal tab", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("workspace-native", 1);
  const adopted = threadWithHistory("native-adopted", 1);
  const work = ProviderInstanceId.make("claude-work");
  const model = CLAUDE_PROVIDER.models[0]!.slug;
  using _environment = installFakeEnvironment([thread, adopted], {
    nativeTerminalAgents: ["claude"],
    settings: {
      providerInstances: { [work]: { driver: "claudeAgent" } },
      projectSettingsOverrides: {
        [PROJECT_ID]: { defaultModelSelection: { instanceId: work, model } },
      },
    },
    providers: [
      { ...CLAUDE_PROVIDER, adoptsNativeTab: true },
      {
        ...CLAUDE_PROVIDER,
        instanceId: work,
        displayName: "Claude Work",
        models: CLAUDE_PROVIDER.models.map((model) => ({
          ...model,
          capabilities: {
            optionDescriptors: [
              {
                id: "effort",
                type: "select",
                label: "Effort",
                options: [{ id: "high", label: "High", isDefault: true }],
              },
            ],
          },
        })),
      },
    ],
  });
  const launches: TerminalOpenInput[] = [];
  const snapshot = ({ threadId, terminalId, cwd }: TerminalOpenInput): TerminalSessionSnapshot => ({
    threadId,
    terminalId,
    cwd,
    worktreePath: null,
    status: "running",
    pid: 42,
    history: "Native agent screen\r\n",
    exitCode: null,
    exitSignal: null,
    label: "Claude Code",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
  const adoptionRequests: TerminalAdoptNativeInput[] = [];
  using _adopt = answerRpc(WS_METHODS.terminalAdoptNative, (input: TerminalAdoptNativeInput) => {
    adoptionRequests.push(input);
    return Effect.succeed({ threadId: adopted.id });
  });
  using _open = answerRpc(WS_METHODS.terminalOpen, (input: TerminalOpenInput) => {
    launches.push(input);
    return Effect.succeed(snapshot(input));
  });
  using _attach = answerRpc(WS_METHODS.terminalAttach, () =>
    launches[0]
      ? Stream.make({ type: "snapshot" as const, snapshot: snapshot(launches[0]) })
      : Stream.empty,
  );
  await using _app = await openTabsApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByRole("tablist", { name: "Workspace tabs" })).toBeVisible();
  await page.getByRole("button", { name: "New tab", exact: true }).click();
  await page.getByRole("menuitem", { name: "Claude Work", exact: true }).click();
  const strip = page.getByRole("tablist", { name: "Workspace tabs" });
  await expect
    .element(strip.getByRole("tab", { name: "Claude Code" }))
    .toHaveAttribute("aria-selected", "true");
  await expect
    .element(page.getByRole("button", { name: "Toggle terminal drawer" }))
    .not.toBeInTheDocument();
  await expect
    .element(page.getByRole("button", { name: "Toggle right panel" }))
    .not.toBeInTheDocument();
  const terminal = page.getByRole("region", { name: "Claude Code", exact: true });
  await expect.element(terminal).toBeVisible();
  await expect
    .element(terminal.getByRole("button", { name: "Close pane" }))
    .not.toBeInTheDocument();
  await expect.element(page.getByLabelText("Terminal input", { exact: true })).toBeVisible();
  await expect.element(page.getByLabelText("Terminal input", { exact: true })).toHaveFocus();
  await page.getByRole("button", { name: "Split", exact: true }).click();
  await expect.element(page.getByRole("menuitem", { name: "Split Terminal" })).toBeVisible();
  await expect.element(page.getByRole("menuitem", { name: "New Terminal" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await page.getByRole("button", { name: "Split", exact: true }).click();
  await page.getByRole("menuitemcheckbox", { name: "Files", exact: true }).click();
  const files = page.getByRole("region", { name: "Files", exact: true });
  await expect.element(files).toBeVisible();
  await expect.element(terminal).toBeVisible();
  await expect.element(page.getByLabelText("Terminal input", { exact: true })).toBeVisible();
  await expect.element(page.getByTestId("composer-editor")).not.toBeVisible();
  await files.getByRole("button", { name: "Close pane" }).click();
  await expect.element(files).not.toBeInTheDocument();
  await expect.element(page.getByLabelText("Terminal input", { exact: true })).toHaveFocus();
  await terminal.click();
  await expect.element(page.getByTestId("composer-editor")).not.toBeVisible();
  await act(async () => updateClientSettings({ terminalPrefixKey: "ctrl-b" }));
  try {
    await userEvent.keyboard("{Control>}b{/Control}[[");
    await expect.element(page.getByText("Copy mode", { exact: true })).toBeVisible();
    await userEvent.keyboard("/");
    await expect.element(page.getByRole("searchbox", { name: "Find in terminal" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByText("Copy mode", { exact: true })).not.toBeInTheDocument();
    await userEvent.keyboard("{Control>}b{/Control}n");
    await expect
      .element(strip.getByRole("tab", { name: "Claude Code" }))
      .toHaveAttribute("aria-selected", "false");
  } finally {
    await act(async () => updateClientSettings({ terminalPrefixKey: "off" }));
  }
  expect(launches).toEqual([
    expect.objectContaining({
      cwd: "/workspace/render",
      nativeAgentAction: "start",
      nativeModelSelection: { instanceId: work, model, options: [{ id: "effort", value: "high" }] },
      terminalId: expect.stringMatching(/^native-claude-/),
    }),
  ]);
  await strip.getByRole("tab", { name: "Claude Code" }).click();
  const launched = launches[0]!;
  await vi.waitFor(() => {
    expect(
      pushTerminalMetadata({
        type: "upsert",
        terminal: {
          ...snapshot(launched),
          hasRunningSubprocess: true,
          nativeSessionAvailable: true,
          ...(launched.nativeModelSelection === undefined
            ? {}
            : { nativeModelSelection: launched.nativeModelSelection }),
          programStatus: { state: "idle", kind: null, progress: null, message: null },
        },
      }),
    ).toBe(true);
  });
  await page.getByRole("button", { name: "Continue in Fox view", exact: true }).click();
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  await expect.element(strip.getByRole("tab", { name: "Claude Code" })).not.toBeInTheDocument();
  expect(adoptionRequests).toEqual([
    { threadId: launched.threadId, terminalId: launched.terminalId, projectId: PROJECT_ID },
  ]);
}, 30_000);

it("adopts a native tab in place with the composer focused and shared storage updated", async () => {
  const siblings = ["first-tab", "second-tab", "third-tab"].map((id) => threadWithHistory(id, 1));
  const adopted = threadWithHistory("adopted-codex", 1);
  using _environment = installFakeEnvironment([...siblings, adopted], {
    nativeTerminalAgents: ["codex"],
    providers: [{ ...CODEX_PROVIDER, adoptsNativeTab: true }],
    acceptCommands: true,
  });
  const project = scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID);
  workspaceLayoutStore
    .getState()
    .initialize(
      siblings.map(({ id }) => ({ project, thread: scopeThreadRef(ENVIRONMENT_ID, id) })),
    );
  let terminal: TerminalSessionSnapshot | undefined;
  using _open = answerRpc(WS_METHODS.terminalOpen, (input: TerminalOpenInput) => {
    terminal = {
      threadId: input.threadId,
      terminalId: input.terminalId,
      cwd: input.cwd,
      worktreePath: null,
      status: "running",
      pid: 42,
      history: "4 tests passed\r\n",
      exitCode: null,
      exitSignal: null,
      label: "Codex",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    return Effect.succeed(terminal);
  });
  using _attach = answerRpc(WS_METHODS.terminalAttach, () =>
    terminal === undefined
      ? Stream.empty
      : Stream.make({ type: "snapshot" as const, snapshot: terminal }),
  );
  using _adopt = answerRpc(WS_METHODS.terminalAdoptNative, () =>
    Effect.succeed({ threadId: adopted.id }),
  );
  await using app = await openTabsApp(`/${ENVIRONMENT_ID}/${siblings[0]!.id}`);
  const strip = page.getByRole("tablist", { name: "Workspace tabs" });
  await page.getByRole("button", { name: "New tab", exact: true }).click();
  await page.getByRole("menuitem", { name: "Codex", exact: true }).click();
  await expect.element(strip.getByRole("tab", { name: "Codex", selected: true })).toBeVisible();
  await vi.waitFor(() => {
    expect(terminal).toBeDefined();
    expect(
      pushTerminalMetadata({
        type: "upsert",
        terminal: {
          ...terminal!,
          hasRunningSubprocess: true,
          nativeSessionAvailable: true,
          programStatus: { state: "idle", kind: null, progress: null, message: null },
        },
      }),
    ).toBe(true);
  });
  const peer = window.open("about:blank");
  if (peer === null) throw new Error("Could not open a second window");
  try {
    const other = createWorkspaceLayoutStore(peer.localStorage);
    other.getState().restore();
    peer.addEventListener("storage", (event) => {
      if (event.key === WORKSPACE_LAYOUT_STORAGE_KEY) other.getState().refreshFromStorage();
    });
    await page.getByRole("button", { name: "Continue in Fox view", exact: true }).click();
    await expect
      .element(strip.getByRole("tab", { name: adopted.title, selected: true }))
      .toBeVisible();
    await expect.element(page.getByTestId("composer-editor")).toHaveFocus();
    expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${adopted.id}`);
    expect(
      strip
        .getByRole("tab")
        .elements()
        .map((tab) => tab.textContent?.trim()),
    ).toEqual([...siblings, adopted].map(({ title }) => title));
    await vi.waitFor(() =>
      expect(other.getState().layout.spaces[0]?.tabs.map(({ thread }) => thread.threadId)).toEqual(
        [...siblings, adopted].map(({ id }) => id),
      ),
    );
    await userEvent.keyboard("How many tests passed?{Enter}");
    await vi.waitFor(() =>
      expect(dispatchedCommands()).toContainEqual(
        expect.objectContaining({ type: "message.dispatch", threadId: adopted.id }),
      ),
    );
  } finally {
    peer.close();
  }
});

it("keeps an exited native terminal visible with recovery actions", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("workspace-native-exit", 1);
  using _environment = installFakeEnvironment([thread], {
    nativeTerminalAgents: ["claude"],
    providers: [CLAUDE_PROVIDER],
  });
  let launch: TerminalOpenInput | undefined;
  const requests: TerminalOpenInput[] = [];
  const stopped = (input: TerminalOpenInput): TerminalSessionSnapshot => ({
    threadId: input.threadId,
    terminalId: input.terminalId,
    cwd: input.cwd,
    worktreePath: null,
    pid: null,
    status: "exited",
    history: "Program output before exit\r\n",
    exitCode: 1,
    exitSignal: null,
    label: "Claude Code",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
  using _open = answerRpc(WS_METHODS.terminalOpen, (input: TerminalOpenInput) => {
    launch = input;
    requests.push(input);
    return Effect.succeed(stopped(input));
  });
  using _attach = answerRpc(WS_METHODS.terminalAttach, () =>
    launch ? Stream.make({ type: "snapshot" as const, snapshot: stopped(launch) }) : Stream.empty,
  );
  await using _app = await openTabsApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await page.getByRole("button", { name: "New tab", exact: true }).click();
  await page.getByRole("menuitem", { name: "Claude Code", exact: true }).click();
  await vi.waitFor(() => {
    expect(launch).toBeDefined();
    if (launch)
      expect(
        pushTerminalMetadata({
          type: "upsert",
          terminal: { ...stopped(launch), hasRunningSubprocess: false },
        }),
      ).toBe(true);
  });
  await expect
    .element(page.getByRole("tab", { name: "Claude Code" }))
    .toHaveAttribute("aria-selected", "true");
  await expect.element(page.getByText("The program exited.", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await vi.waitFor(() => expect(requests[1]).toMatchObject({ nativeAgentAction: "retry" }));
  expect(requests[1]?.nativeModelSelection).toBeUndefined();
  await expect
    .element(page.getByRole("button", { name: "Open a chat instead", exact: true }))
    .toBeVisible();
  await expect
    .element(page.getByRole("region", { name: "Claude Code", exact: true }))
    .toBeVisible();

  pushTerminalMetadata({
    type: "upsert",
    terminal: {
      ...stopped(launch!),
      hasRunningSubprocess: false,
      nativeConversationMissing: true,
    },
  });
  await expect
    .element(page.getByText("Fox could not find this conversation.", { exact: true }))
    .toBeVisible();
  await page.getByRole("button", { name: "Start again", exact: true }).click();
  await vi.waitFor(() => expect(requests[2]).toMatchObject({ nativeAgentAction: "retry" }));
});

const NATIVE_CODEX = "native-codex-a23c32d7-a8a0-40f2-b453-bfb5c615335d";

it.each([
  { name: "no panel entry", savedPane: NATIVE_CODEX },
  { name: "no panel entry and no terminal in the pane", savedPane: null },
])("reopens a native agent tab saved with $name", async ({ savedPane }) => {
  await page.viewport(1400, 900);
  const project = scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID);
  using _environment = installFakeEnvironment([threadWithHistory("native-restore", 1)], {
    nativeTerminalAgents: ["codex"],
  });
  const draftId = DraftId.make("native-restore-draft");
  const thread = scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("native-restore-thread"));
  useComposerDraftStore
    .getState()
    .setLogicalProjectDraftThreadId(`terminal:${draftId}`, project, draftId, {
      threadId: thread.threadId,
    });
  const store = createWorkspaceLayoutStore(localStorage);
  store.getState().initialize([]);
  store.getState().updateLayout(() =>
    updateWorkspaceTab(
      openWorkspaceTerminalTab(EMPTY_WORKSPACE_LAYOUT, project, thread, NATIVE_CODEX, draftId),
      project,
      scopedThreadKey(thread),
      ({ terminalId: _saved, ...tab }) => ({
        ...tab,
        panes: {
          ...tab.panes,
          beside: {
            kind: "terminal",
            thread,
            ...(savedPane === null ? {} : { terminalId: savedPane }),
          },
        },
      }),
    ),
  );
  workspaceLayoutStore.setState(workspaceLayoutStore.getInitialState());
  using _cleanup = {
    [Symbol.dispose]: () => {
      useComposerDraftStore.getState().clearDraftThread(draftId);
      useRightPanelStore.setState(useRightPanelStore.getInitialState());
      localStorage.removeItem(WORKSPACE_LAYOUT_STORAGE_KEY);
      workspaceLayoutStore.setState(workspaceLayoutStore.getInitialState());
    },
  };
  const started: string[] = [];
  using _open = answerRpc(WS_METHODS.terminalOpen, (input: TerminalOpenInput) => {
    started.push(input.terminalId);
    return Effect.never;
  });
  const attached = Promise.withResolvers<string>();
  using _attach = answerRpc(WS_METHODS.terminalAttach, (input: TerminalAttachInput) => {
    attached.resolve(input.terminalId);
    return Stream.never;
  });
  await using _app = await openTabsApp(`/draft/${draftId}`);

  await expect.element(page.getByRole("region", { name: "Codex", exact: true })).toBeVisible();
  expect(await attached.promise).toBe(NATIVE_CODEX);
  expect(started).toEqual([]);
});

it.each([
  { agent: "Codex", terminalId: NATIVE_CODEX, missing: true, width: 1400 },
  { agent: "Codex", terminalId: NATIVE_CODEX, missing: true, width: 900 },
  { agent: "Codex", terminalId: NATIVE_CODEX, missing: false, width: 600 },
  {
    agent: "Claude Code",
    terminalId: "native-claude-a23c32d7-a8a0-40f2-b453-bfb5c615335d",
    missing: false,
    width: 900,
  },
])(
  "keeps a restored $agent on screen as it starts again in a $width px window",
  async ({ agent, terminalId, missing, width }) => {
    await page.viewport(width, 900);
    const project = scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID);
    using _environment = installFakeEnvironment([threadWithHistory("native-again", 1)], {
      nativeTerminalAgents: ["codex", "claude"],
      providers: [CODEX_PROVIDER, CLAUDE_PROVIDER],
    });
    const draftId = DraftId.make("native-again-draft");
    const thread = scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("native-again-thread"));
    useComposerDraftStore
      .getState()
      .setLogicalProjectDraftThreadId(`terminal:${draftId}`, project, draftId, {
        threadId: thread.threadId,
      });
    const store = createWorkspaceLayoutStore(localStorage);
    store.getState().initialize([]);
    store
      .getState()
      .updateLayout(() =>
        openWorkspaceTerminalTab(EMPTY_WORKSPACE_LAYOUT, project, thread, terminalId, draftId),
      );
    workspaceLayoutStore.setState(workspaceLayoutStore.getInitialState());
    using _cleanup = {
      [Symbol.dispose]: () => {
        useComposerDraftStore.getState().clearDraftThread(draftId);
        useRightPanelStore.setState(useRightPanelStore.getInitialState());
        localStorage.removeItem(WORKSPACE_LAYOUT_STORAGE_KEY);
        workspaceLayoutStore.setState(workspaceLayoutStore.getInitialState());
      },
    };
    const session = (status: "exited" | "running"): TerminalSessionSnapshot => ({
      threadId: thread.threadId,
      terminalId,
      cwd: "/repo",
      worktreePath: null,
      pid: status === "running" ? 5 : null,
      status,
      history: "Agent output\r\n",
      exitCode: null,
      exitSignal: null,
      label: agent,
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    const list = (status: "exited" | "running") =>
      pushTerminalMetadata({
        type: "upsert",
        terminal: {
          ...session(status),
          hasRunningSubprocess: status === "running",
          ...(missing && status === "exited" ? { nativeConversationMissing: true } : {}),
        },
      });
    using _attach = answerRpc(WS_METHODS.terminalAttach, () =>
      Stream.concat(
        Stream.make({ type: "snapshot" as const, snapshot: session("exited") }),
        Stream.never,
      ),
    );
    using _open = answerRpc(WS_METHODS.terminalOpen, () =>
      Effect.sync(() => {
        list("running");
        return session("running");
      }),
    );
    await using _app = await openTabsApp(`/draft/${draftId}`);
    const pane = page.getByRole("region", { name: agent, exact: true });
    await expect.element(pane).toBeVisible();
    await vi.waitFor(() => expect(list("exited")).toBe(true));

    const again = page.getByRole("button", {
      name: missing ? "Start again" : "Try again",
      exact: true,
    });
    await expect.element(again).toBeVisible();
    (again.element() as HTMLElement).click();

    await expect.element(again).not.toBeInTheDocument();
    await expect.element(pane).toBeVisible();
    await expect.element(page.getByText("What should we build?")).not.toBeVisible();
  },
);

it("saves everything a new native tab needs before the tab itself", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("native-save", 1);
  using _environment = installFakeEnvironment([thread], {
    nativeTerminalAgents: ["codex"],
    providers: [CODEX_PROVIDER],
  });
  using _attach = answerRpc(WS_METHODS.terminalAttach, () => Stream.never);
  const launched = Promise.withResolvers<TerminalOpenInput>();
  using _opened = answerRpc(WS_METHODS.terminalOpen, (input: TerminalOpenInput) => {
    launched.resolve(input);
    return Effect.succeed({
      ...input,
      worktreePath: null,
      pid: 5,
      status: "running" as const,
      history: "",
      exitCode: null,
      exitSignal: null,
      label: "Codex",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
  });
  await using _app = await openTabsApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const disk = Promise.withResolvers<string[]>();
  const stopWatching = workspaceLayoutStore.subscribe(({ layout }) => {
    const opened = layout.spaces.some(({ tabs }) => tabs.some((tab) => tab.terminalTabId));
    if (opened) disk.resolve(Object.values({ ...localStorage }));
  });
  using _watch = { [Symbol.dispose]: stopWatching };
  await page.getByRole("button", { name: "New tab", exact: true }).click();
  await page.getByRole("menuitem", { name: "Codex", exact: true }).click();

  const { threadId, terminalId } = await launched.promise;
  const saved = await disk.promise;
  expect(saved.filter((text) => text.includes(threadId))).toHaveLength(3);
  expect(saved.filter((text) => text.includes(terminalId))).toHaveLength(2);
});

it("keeps a new thread beside chats and restores it after Settings", async () => {
  await page.viewport(1400, 900);
  const first = threadWithHistory("workspace-draft-first", 1);
  using _environment = installFakeEnvironment([first], { acceptCommands: true });
  await using app = await openTabsApp(`/${ENVIRONMENT_ID}/${first.id}`);
  using _locationTracking = { [Symbol.dispose]: startMainAppLocationTracking(app.router) };
  const strip = page.getByRole("tablist", { name: "Workspace tabs" });
  const firstTab = strip.getByRole("tab", { name: first.title });
  const draft = strip.getByRole("tab", { name: "New chat", exact: true });
  await expect.element(firstTab).toBeVisible();

  await userEvent.keyboard("{ControlOrMeta>}t{/ControlOrMeta}");
  await expect.element(draft).toHaveAttribute("aria-selected", "true");
  const emptyDraftPath = app.router.state.location.pathname;
  await userEvent.keyboard("{ControlOrMeta>}t{/ControlOrMeta}");
  expect(app.router.state.location.pathname).toBe(emptyDraftPath);
  expect(strip.getByRole("tab").all()).toHaveLength(2);

  const editor = page.getByTestId("composer-editor");
  await editor.click();
  await insertText("Keep this draft");
  await expect.element(editor).toHaveTextContent("Keep this draft");
  await app.router.navigate({ to: "/settings/general" });
  await expect.element(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
  await expect
    .poll(() => layoutIssues(page.getByRole("dialog", { name: "Settings" }).element()))
    .toEqual([]);
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("dialog", { name: "Settings" })).not.toBeInTheDocument();
  await expect.poll(() => app.router.state.location.pathname).toBe(emptyDraftPath);
  await expect.element(draft).toHaveAttribute("aria-selected", "true");
  await expect.element(editor).toHaveTextContent("Keep this draft");

  await userEvent.keyboard("{ControlOrMeta>}t{/ControlOrMeta}");
  await vi.waitFor(() => expect(draft.all()).toHaveLength(2));
  await userEvent.keyboard("{ControlOrMeta>}w{/ControlOrMeta}");
  await expect.element(editor).toHaveTextContent("Keep this draft");
  expect(app.router.state.location.pathname).toBe(emptyDraftPath);
  await firstTab.click();
  await expect.element(firstTab).toHaveAttribute("aria-selected", "true");
  await draft.click();
  await expect.element(editor).toHaveTextContent("Keep this draft");

  await page.viewport(390, 800);
  await expect.element(strip).not.toBeInTheDocument();
  await expect.element(editor).toHaveTextContent("Keep this draft");
});

// oxlint-disable-next-line t3code/no-test-timeout-or-unreasoned-skip -- Passed in 17.2s in the isolated browser run.
it("scrolls the active workspace tab into view without a scrollbar", async () => {
  await page.viewport(800, 850);
  const threads = Array.from({ length: 8 }, (_, index) =>
    threadWithHistory(`workspace-tab-with-a-long-name-${index}`, 1),
  );
  using _environment = installFakeEnvironment(threads, { acceptCommands: true });
  await using app = await openTabsApp(`/${ENVIRONMENT_ID}/${threads[0]!.id}`);
  const strip = page.getByRole("tablist", { name: "Workspace tabs" });
  const tabs = strip.getByRole("tab");
  await expect.element(tabs.first()).toHaveAttribute("aria-selected", "true");
  const selectTab = (threadId: ThreadId) =>
    app.router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: ENVIRONMENT_ID, threadId },
    });
  for (const thread of threads.slice(1)) await selectTab(thread.id);
  await selectTab(threads[0]!.id);
  await expect.element(tabs.first()).toHaveAttribute("aria-selected", "true");
  expect(tabs.all()).toHaveLength(threads.length);
  const list = strip.element();
  expect(getComputedStyle(list).scrollbarWidth).toBe("none");
  expect(list.scrollWidth).toBeGreaterThan(list.clientWidth);
  list.dispatchEvent(new WheelEvent("wheel", { deltaY: 100, cancelable: true }));
  expect(list.scrollLeft).toBeGreaterThan(0);
  await selectTab(threads.at(-1)!.id);
  await expect.element(tabs.last()).toHaveAttribute("aria-selected", "true");
  await vi.waitFor(() => {
    expect(tabs.last().element().getBoundingClientRect().right).toBeLessThanOrEqual(
      list.getBoundingClientRect().right + 1,
    );
  });
  (tabs.last().element() as HTMLElement).focus();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(tabs.first()).toHaveAttribute("aria-selected", "true");
  expect(list.scrollLeft).toBe(0);
}, 30_000);

it.each([1100, 800])(
  "keeps Changes and draft panel controls on one row at %i px",
  async (width) => {
    await page.viewport(width, 850);
    const first = threadWithHistory(`workspace-draft-controls-${width}`, 1);
    using _environment = installFakeEnvironment([first], { acceptCommands: true });
    using _status = vi
      .spyOn(vcsEnvironment, "status")
      .mockReturnValue(
        Atom.make(
          AsyncResult.success({ isRepo: true, refName: "main", workingTree: { files: [] } }),
        ) as never,
      );
    using _preview = vi
      .spyOn(reviewEnvironment, "diffPreview")
      .mockReturnValue(
        Atom.make(
          AsyncResult.success({ sources: [{ kind: "branch-range", files: [{ path: "a.ts" }] }] }),
        ) as never,
      );
    await using _app = await openTabsApp(`/${ENVIRONMENT_ID}/${first.id}`);
    await userEvent.keyboard("{ControlOrMeta>}t{/ControlOrMeta}");
    const changes = page.getByRole("button", { name: "Changes 1", exact: true });
    const controls = page.getByRole("button", { name: "Split", exact: true });
    await expect.element(changes).toBeVisible();
    await expect.element(controls).toBeVisible();
    const change = changes.element().getBoundingClientRect();
    const panel = controls.element().getBoundingClientRect();
    expect(change.right).toBeLessThanOrEqual(panel.left);
    expect(Math.abs(change.top + change.height / 2 - panel.top - panel.height / 2)).toBeLessThan(2);
    const lastTab = page.getByRole("tablist", { name: "Workspace tabs" }).getByRole("tab").last();
    const newTab = page.getByRole("button", { name: "New tab", exact: true });
    const tab = lastTab.element().parentElement!.getBoundingClientRect();
    const plus = newTab.element().getBoundingClientRect();
    expect(plus.left - tab.right).toBeGreaterThanOrEqual(0);
    expect(plus.left - tab.right).toBeLessThan(12);
    expect(plus.top + plus.height / 2, JSON.stringify({ plus, change, tab })).toBeCloseTo(
      change.top + change.height / 2,
      0,
    );
  },
);

it("keeps both draft sessions when New Thread reuses an earlier empty tab", async () => {
  await page.viewport(1100, 850);
  const first = threadWithHistory("workspace-reuse-draft", 1);
  using _environment = installFakeEnvironment([first], { acceptCommands: true });
  await using app = await openTabsApp(`/${ENVIRONMENT_ID}/${first.id}`);
  const strip = page.getByRole("tablist", { name: "Workspace tabs" });
  const drafts = strip.getByRole("tab", { name: "New chat", exact: true });
  await userEvent.keyboard("{ControlOrMeta>}t{/ControlOrMeta}");
  await expect.element(drafts).toBeVisible();
  const firstRoute = app.router.state.location.pathname;
  const editor = page.getByTestId("composer-editor");
  await editor.click();
  await insertText("Draft A");
  await userEvent.keyboard("{ControlOrMeta>}t{/ControlOrMeta}");
  await vi.waitFor(() => expect(drafts.all()).toHaveLength(2));
  const secondId = DraftId.make(app.router.state.location.pathname.split("/").at(-1)!);
  await drafts.nth(0).click();
  await editor.click();
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}{Backspace}");
  await userEvent.keyboard("{ControlOrMeta>}t{/ControlOrMeta}");
  expect(app.router.state.location.pathname).toBe(firstRoute);
  expect(useComposerDraftStore.getState().getDraftSession(secondId)).not.toBeNull();
});

it("turns a sent draft into a chat in the same tab", async () => {
  await page.viewport(1400, 900);
  const first = threadWithHistory("workspace-promote-first", 1);
  using _environment = installFakeEnvironment([first], {
    acceptCommands: true,
    settings: { defaultThreadEnvMode: "local" },
  });
  const launch = vi.fn((input: OrchestrationV2ThreadLaunchInput) =>
    Effect.succeed(
      publishLaunchedThread({
        ...threadWithHistory(input.threadId!, 1),
        title: "Started chat",
      }),
    ),
  );
  using _launch = answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, launch);
  using _promotion = {
    [Symbol.dispose]: subscribeDraftThreadPromotion({
      registry: appAtomRegistry,
      threadShellAtom: environmentThreadShells.quietThreadShellAtom,
      threadRefsAtom: environmentThreadShells.threadRefsAtom,
    }),
  };
  await using app = await openTabsApp(`/${ENVIRONMENT_ID}/${first.id}`);
  const strip = page.getByRole("tablist", { name: "Workspace tabs" });
  await expect.element(strip.getByRole("tab", { name: first.title })).toBeVisible();
  const draftId = DraftId.make("workspace-promote-draft");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("workspace-promoted"),
      envMode: "local",
      workspaceExplicit: true,
    });
  await app.router.navigate({ to: "/draft/$draftId", params: { draftId } });
  const draft = strip.getByRole("tab", { name: "New chat", exact: true });
  await expect.element(draft).toHaveAttribute("aria-selected", "true");
  const tabId = draft.element().id;
  const editor = page.getByTestId("composer-editor");
  await editor.click();
  await insertText("Start this chat");
  await expect.element(editor).toHaveTextContent("Start this chat");
  await page.getByRole("button", { name: "Submit message", exact: true }).click();
  await vi.waitFor(() =>
    expect(launch).toHaveBeenCalledWith(
      expect.objectContaining({
        initialMessage: expect.objectContaining({ text: "Start this chat" }),
      }),
      ENVIRONMENT_ID,
    ),
  );
  const chat = strip.getByRole("tab", { name: "Started chat" });
  await expect.element(chat).toHaveAttribute("aria-selected", "true");
  await vi.waitFor(() =>
    expect(app.router.state.location.pathname).toMatch(new RegExp(`^/${ENVIRONMENT_ID}/`)),
  );
  expect(chat.element().id).toBe(tabId);
  expect(strip.getByRole("tab").all()).toHaveLength(2);
});

it("shows a saved native title and closes only unused terminal tabs from the tab menu", async () => {
  await page.viewport(1400, 900);
  const chat = threadWithHistory("saved-terminal-tabs", 1);
  const project = scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID);
  const host = scopeThreadRef(ENVIRONMENT_ID, chat.id);
  const terminals = (
    [
      ["saved-native", "native-claude-a23c32d7-a8a0-40f2-b453-bfb5c615335d"],
      ["unused-shell", DEFAULT_TERMINAL_ID],
      ["unused-native", "native-codex-a23c32d7-a8a0-40f2-b453-bfb5c615335d"],
    ] as const
  ).map(([name, terminalId]) => ({
    thread: scopeThreadRef(ENVIRONMENT_ID, ThreadId.make(name)),
    draftId: DraftId.make(`draft-${name}`),
    terminalId,
  }));
  using _environment = installFakeEnvironment([chat]);
  using _info = answerRpc(
    WS_METHODS.terminalInspectTab,
    (input: { threadId: string; checkUnused?: boolean }) =>
      Effect.succeed({
        title: input.threadId === "saved-native" ? "Saved task title" : null,
        ...(input.checkUnused ? { unused: input.threadId !== "saved-native" } : {}),
      }),
  );
  const attach = vi.fn(() => Stream.empty);
  const open = vi.fn(() => Effect.die("Inactive terminal tabs must stay stopped"));
  using _attach = answerRpc(WS_METHODS.terminalAttach, attach);
  using _open = answerRpc(WS_METHODS.terminalOpen, open);
  await using _app = await openTabsApp(`/${ENVIRONMENT_ID}/${chat.id}`);
  const strip = page.getByRole("tablist", { name: "Workspace tabs" });
  await expect.element(strip.getByRole("tab", { name: chat.title })).toBeVisible();

  await act(() => {
    const drafts = useComposerDraftStore.getState();
    for (const { draftId, thread } of terminals) {
      drafts.setLogicalProjectDraftThreadId(`terminal:${draftId}`, project, draftId, {
        threadId: thread.threadId,
      });
    }
    workspaceLayoutStore.getState().updateLayout((layout) =>
      openWorkspaceTab(
        terminals.reduce(
          (current, { thread, terminalId, draftId }) =>
            openWorkspaceTerminalTab(current, project, thread, terminalId, draftId),
          layout,
        ),
        project,
        host,
      ),
    );
  });

  const unusedTab = strip.getByRole("tab", { name: "Terminal", exact: true });
  const unusedNative = strip.getByRole("tab", { name: "Codex", exact: true });
  await expect.element(unusedTab).toBeVisible();
  await expect.element(unusedNative).toBeVisible();
  await expect.element(strip.getByRole("tab", { name: "Saved task title" })).toBeVisible();
  await expect
    .element(page.getByTestId("sidebar-draft-row").filter({ hasText: "Saved task title" }))
    .toBeVisible();
  await unusedTab.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Close unused tabs" }).click();
  await expect.element(unusedTab).not.toBeInTheDocument();
  await expect.element(unusedNative).not.toBeInTheDocument();
  await expect.element(strip.getByRole("tab", { name: "Saved task title" })).toBeVisible();
  expect(attach).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
});

it("loads saved terminal titles for visible tabs without inspecting the entire strip", async () => {
  await page.viewport(1400, 900);
  const chat = threadWithHistory("native-title-host", 1);
  using _environment = installFakeEnvironment([chat]);
  const inspect = vi.fn(() => Effect.succeed({ title: "Saved task title" }));
  using _info = answerRpc(WS_METHODS.terminalInspectTab, inspect);
  await using _app = await openTabsApp(`/${ENVIRONMENT_ID}/${chat.id}`);
  const strip = page.getByRole("tablist", { name: "Workspace tabs" });
  await expect.element(strip.getByRole("tab", { name: chat.title })).toBeVisible();
  const project = scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID);
  const host = scopeThreadRef(ENVIRONMENT_ID, chat.id);
  await act(() => {
    workspaceLayoutStore.getState().updateLayout((layout) => {
      let next = layout;
      for (let index = 0; index < 80; index++) {
        next = openWorkspaceTerminalTab(
          next,
          project,
          scopeThreadRef(ENVIRONMENT_ID, ThreadId.make(`saved-title-${index}`)),
          "native-claude-a23c32d7-a8a0-40f2-b453-bfb5c615335d",
        );
      }
      return openWorkspaceTab(next, project, host);
    });
  });
  await expect
    .element(strip.getByRole("tab", { name: "Saved task title", exact: true }).first())
    .toBeVisible();
  expect(strip.getByRole("tab").all()).toHaveLength(81);
  expect(inspect.mock.calls.length).toBeLessThan(20);
});

// oxlint-disable-next-line t3code/no-test-timeout-or-unreasoned-skip -- Passed in 18.9s in the isolated browser run.
it("keeps workspace tabs in the project and closes and reopens them without changing threads", async () => {
  await page.viewport(1400, 900);
  const first = threadWithHistory("workspace-first", 1);
  const second = threadWithHistory("workspace-second", 1);
  using _environment = installFakeEnvironment([first, second], { acceptCommands: true });
  await using app = await openTabsApp(`/${ENVIRONMENT_ID}/${first.id}`);
  await expect.element(page.getByRole("list", { name: "Spaces" })).not.toBeInTheDocument();
  const strip = page.getByRole("tablist", { name: "Workspace tabs" });
  const firstTab = strip.getByRole("tab", { name: first.title });
  const secondTab = strip.getByRole("tab", { name: second.title });
  await expect.element(firstTab).toHaveAttribute("aria-selected", "true");
  await expect.element(page.getByRole("region", { name: "Files" })).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Split" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Files", exact: true }).click();
  await expect.element(page.getByRole("region", { name: "Files" })).toBeVisible();

  await app.router.navigate({
    to: "/$environmentId/$threadId",
    params: {
      environmentId: ENVIRONMENT_ID,
      threadId: second.id,
    },
  });
  await expect.element(secondTab).toHaveAttribute("aria-selected", "true");
  await expect.element(page.getByRole("tabpanel", { name: second.title })).toBeVisible();
  for (const locator of [firstTab, secondTab]) {
    const tab = locator.element();
    const panel = document.getElementById(tab.getAttribute("aria-controls") ?? "");
    expect(panel?.getAttribute("aria-labelledby")).toBe(tab.id);
  }

  app.router.history.back();
  await expect.element(firstTab).toHaveAttribute("aria-selected", "true");
  app.router.history.forward();
  await expect.element(secondTab).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: `Close ${second.title}` }).click();
  await expect.element(firstTab).toHaveAttribute("aria-selected", "true");
  await expect.element(secondTab).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Reopen tab" }).click();
  await expect.element(secondTab).toHaveAttribute("aria-selected", "true");
  expect(dispatchedCommands().filter((command) => command.type !== "thread.visit")).toEqual([]);
}, 30_000);

it("keeps the workspace chat selected while an image preview owns the keyboard", async () => {
  const first = threadWithHistory("media-shortcut-first", 1);
  const second = threadWithHistory("media-shortcut-second", 1);
  using _environment = installFakeEnvironment([first, second], { acceptCommands: true });
  using _uploads = acceptAttachmentUploads();
  await using app = await openTabsApp(`/${ENVIRONMENT_ID}/${first.id}`);
  const firstTab = page.getByRole("tab", { name: first.title });
  const secondTab = page.getByRole("tab", { name: second.title });
  await expect.element(firstTab).toHaveAttribute("aria-selected", "true");
  await app.router.navigate({ to: `/${ENVIRONMENT_ID}/${second.id}` });
  await expect.element(secondTab).toHaveAttribute("aria-selected", "true");
  await firstTab.click();

  const editor = page.getByTestId("composer-editor");
  await editor.click();
  const clipboardData = new DataTransfer();
  clipboardData.items.add(new File([PNG], "preview.png", { type: "image/png" }));
  editor.element().dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true }));
  await page.getByRole("button", { name: "Preview preview.png" }).click();
  const closePreview = page.getByRole("button", { name: "Close image preview" });
  await expect.element(closePreview).toBeVisible();

  const nextChat = () =>
    userEvent.keyboard(
      /Mac/.test(navigator.platform)
        ? "{Meta>}{Shift>}]{/Shift}{/Meta}"
        : "{Control>}{Shift>}]{/Shift}{/Control}",
    );
  await nextChat();
  await userEvent.keyboard("{Escape}");
  await expect.element(closePreview).not.toBeInTheDocument();
  await expect.element(firstTab).toHaveAttribute("aria-selected", "true");

  await nextChat();
  await expect.element(secondTab).toHaveAttribute("aria-selected", "true");
});

it("reuses an open sidebar chat tab and closes the last tab without ending its chat", async () => {
  await page.viewport(1400, 900);
  const first = {
    ...threadWithHistory("workspace-return-first", 1),
    shell: { status: "running", activityRunStatus: "running" } as const,
  };
  const second = threadWithHistory("workspace-return-second", 1);
  using _environment = installFakeEnvironment([first, second], { acceptCommands: true });
  await using app = await openTabsApp(`/${ENVIRONMENT_ID}/${first.id}`);
  const strip = page.getByRole("tablist", { name: "Workspace tabs" });
  const firstTab = strip.getByRole("tab", { name: new RegExp(first.title) });
  const secondTab = strip.getByRole("tab", { name: second.title });
  await expect.element(firstTab).toHaveAttribute("aria-selected", "true");
  await page.getByTestId("sidebar-row-agent").filter({ hasText: second.title }).click();
  await expect.element(secondTab).toHaveAttribute("aria-selected", "true");
  const firstRow = page.getByTestId("sidebar-row-agent").filter({ hasText: first.title });
  await firstRow.click();
  await expect.element(firstTab).toHaveAttribute("aria-selected", "true");
  expect(strip.getByRole("tab").all()).toHaveLength(2);
  await page.getByRole("button", { name: `Close ${second.title}` }).click();
  await expect.element(firstTab).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: `Close ${first.title}` }).click();
  await expect.poll(() => app.router.state.location.pathname).toBe("/");
  await expect.element(firstRow).toBeVisible();
  await expect.element(strip).not.toBeInTheDocument();
  const createChat = page
    .elementLocator(document.querySelector('[data-slot="sidebar-inset"]')!)
    .getByRole("button", { name: "New chat", exact: true });
  await expect.element(createChat).toHaveFocus();
  expect(dispatchedCommands().filter((command) => command.type !== "thread.visit")).toEqual([]);
});

// oxlint-disable-next-line t3code/no-test-timeout-or-unreasoned-skip -- Exercises two sheet transitions and concurrent history updates in the same session.
it(
  "keeps the main composer usable while two workspace chats receive large updates",
  { timeout: 35_000 },
  async () => {
    const running = (name: string) => {
      const history = threadWithHistory(name, 1);
      return {
        ...history,
        runs: [{ ...history.runs[0]!, status: "running" as const, completedAt: null }],
      };
    };
    const first = running("workspace-busy-first");
    const second = running("workspace-busy-second");
    using _environment = installFakeEnvironment([first, second], { acceptCommands: true });
    await page.viewport(1400, 900);
    await using app = await openTabsApp(`/${ENVIRONMENT_ID}/${first.id}`);
    await expect.element(page.getByRole("tab", { name: first.title })).toBeVisible();
    await userEvent.keyboard("{ControlOrMeta>}k{/ControlOrMeta}");
    const palette = page.getByRole("dialog");
    await palette.getByRole("combobox").fill(second.title);
    await palette.getByRole("option", { name: new RegExp(`^Open ${second.title} beside`) }).click();
    const side = page.getByRole("region", { name: second.title });
    await expect.element(side.getByRole("button", { name: "Close " + second.title })).toBeVisible();
    const sideComposer = side.getByTestId("composer-editor");
    await expect.element(sideComposer).toBeVisible();
    await expect.element(side.getByTestId("chat-live-activity")).toBeVisible();
    await sideComposer.click();
    await vi.waitFor(() =>
      expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${second.id}`),
    );
    await page.viewport(700, 900);
    await page.getByRole("button", { name: "Split", exact: true }).click();
    await page.getByRole("menuitemcheckbox", { name: "Files", exact: true }).click();
    await expect.element(page.getByRole("region", { name: "Files" })).toBeVisible();
    await vi.waitFor(() =>
      expect(app.router.state.location.pathname).toBe("/" + ENVIRONMENT_ID + "/" + first.id),
    );
    await userEvent.keyboard("{Escape}");
    await page.getByRole("button", { name: "Switch pane", exact: true }).click();
    await page.getByRole("menuitem", { name: second.title, exact: true }).click();
    await expect.element(sideComposer).toBeVisible();
    await vi.waitFor(() =>
      expect(app.router.state.location.pathname).toBe("/" + ENVIRONMENT_ID + "/" + second.id),
    );
    await userEvent.keyboard("{ControlOrMeta>}k{/ControlOrMeta}");
    await palette.getByRole("combobox").fill("Open Changes beside");
    await palette.getByRole("option", { name: /^Open Changes beside/ }).click();
    await expect.element(page.getByRole("region", { name: "Changes" })).toBeVisible();
    await vi.waitFor(() =>
      expect(app.router.state.location.pathname).toBe("/" + ENVIRONMENT_ID + "/" + first.id),
    );
    await userEvent.keyboard("{Escape}");
    await page.viewport(1400, 900);
    const main = page
      .getByRole("region", { name: "Chat", exact: true })
      .getByTestId("composer-editor");
    await main.click();
    await vi.waitFor(() =>
      expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${first.id}`),
    );

    const sendOutput = (index: number) => {
      for (const thread of [first, second]) {
        const source = thread.items[0]!;
        pushThreadEvent({
          id: EventId.make(`workspace-stream-${thread.id}-${index}`),
          type: "turn-item.updated",
          threadId: thread.id,
          occurredAt: source.updatedAt,
          payload: {
            ...source,
            id: TurnItemId.make(`workspace-command-${thread.id}`),
            ordinal: 3,
            status: "running",
            completedAt: null,
            type: "command_execution",
            input: `printf ${thread.id}`,
            output: `Prefix ${index}\n${"streamed output line\n".repeat(1600)}tail ${index}`,
          },
        } as never);
      }
    };
    sendOutput(0);
    const typed = userEvent.keyboard("keep typing");
    for (let index = 1; index < 8; index += 1) {
      sendOutput(index);
      await vi.waitFor(() => {
        for (const thread of [first, second]) {
          const rows = appAtomRegistry.get(
            environmentThreadDetails.quietVisibleTurnItemsAtom(
              scopeThreadRef(ENVIRONMENT_ID, thread.id),
            ),
          );
          const command = rows.findLast(({ item }) => item.type === "command_execution")?.item;
          expect(command?.type === "command_execution" ? command.output : null).toContain(
            `tail ${index}`,
          );
        }
      });
    }
    await typed;
    await expect.element(main).toHaveTextContent("keep typing");
    await expect
      .element(side.getByText(`printf ${second.id}`, { exact: true }).first())
      .toBeVisible();
  },
);

it("scopes progress to each workspace chat and removes it when that run ends", async () => {
  const running = (name: string) => {
    const history = threadWithHistory(name, 1);
    const run = { ...history.runs[0]!, status: "running" as const, completedAt: null };
    return {
      ...history,
      runs: [run],
      projection: {
        plans: [
          {
            id: PlanId.make(`${name}-plan`),
            threadId: history.id,
            nodeId: NodeId.make(`${name}-node`),
            runId: run.id,
            reportedByRunId: run.id,
            kind: "todo_list" as const,
            status: "active" as const,
            steps: [{ id: "current", text: `Work for ${name}`, status: "running" as const }],
          },
        ],
      },
    };
  };
  const first = running("first-chat");
  const second = running("second-chat");
  using _environment = installFakeEnvironment([first, second]);
  await page.viewport(1400, 900);
  await using _app = await openTabsApp(`/${ENVIRONMENT_ID}/${first.id}`);
  const firstProgress = page
    .getByRole("region", { name: "Chat", exact: true })
    .getByRole("button", { name: /Work for first-chat/ });
  await expect.element(firstProgress).toBeVisible();
  const project = scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID);
  const tabId = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, first.id));
  await act(() =>
    workspaceLayoutStore.getState().updateLayout((layout) =>
      updateWorkspaceTab(layout, project, tabId, (tab) =>
        addWorkspacePalettePane(
          tab,
          "side",
          {
            kind: "chat",
            thread: scopeThreadRef(ENVIRONMENT_ID, second.id),
          },
          "horizontal",
        ),
      ),
    ),
  );
  const side = page.getByRole("region", { name: second.title });
  const secondProgress = side.getByRole("button", { name: /Work for second-chat/ });
  await expect.element(secondProgress).toBeVisible();
  await expect.element(firstProgress).toBeVisible();
  await expect
    .element(side.getByRole("button", { name: /Work for first-chat/ }))
    .not.toBeInTheDocument();

  const endRun = (thread: typeof first, status: "interrupted" | "completed") => {
    const at = thread.items[0]!.updatedAt;
    pushThreadEvent({
      id: EventId.make(`progress-${status}`),
      type: "run.updated",
      threadId: thread.id,
      occurredAt: at,
      payload: { ...thread.runs[0]!, status, completedAt: at },
    });
  };
  endRun(first, "interrupted");
  await expect.element(firstProgress).not.toBeInTheDocument();
  await expect.element(secondProgress).toBeVisible();
  endRun(second, "completed");
  await expect.element(secondProgress).not.toBeInTheDocument();
});

it("offers a finished Codex session in the chat title menu", async () => {
  const codex = ProviderInstanceId.make("codex");
  const driver = ProviderDriverKind.make("codex");
  const base = threadWithHistory("finished-codex", 1, { instanceId: codex, model: "gpt-5.5" });
  const saved = coldClaudeThread().providerThreads[0]!;
  const thread = {
    ...base,
    runs: base.runs.map((run) => ({ ...run, providerThreadId: saved.id })),
    providerThreads: [
      {
        ...saved,
        appThreadId: base.id,
        driver,
        providerInstanceId: codex,
        nativeThreadRef: {
          driver,
          nativeId: "aa897612-7df9-426c-8937-f1f16fa18e09",
          strength: "strong" as const,
        },
      },
    ],
  };
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    providers: [CODEX_PROVIDER],
  });
  using _unavailable = answerRpc(WS_METHODS.terminalContinueThread, () =>
    Effect.fail(new ThreadTerminalUnavailableError({ threadId: thread.id, reason: "no-session" })),
  );
  await page.viewport(1400, 900);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await page.getByRole("button", { name: /^Chat actions/ }).click();
  await page.getByRole("menuitem", { name: "Open in program" }).click();
  await expect.element(page.getByText("No saved session", { exact: true })).toBeVisible();
});

it.each(["standard", "terminal"] as const)(
  "returns keyboard focus after a native terminal in %s look",
  async (look) => {
    const thread = { ...coldClaudeThread(), title: "Fix slug tests" };
    using _environment = installFakeEnvironment([thread], {
      acceptCommands: true,
      providers: [CLAUDE_PROVIDER],
    });
    await page.viewport(1400, 900);
    await using _app = await openTabsApp(`/${ENVIRONMENT_ID}/${thread.id}`);
    await act(async () => updateClientSettings({ look }));

    if (look === "standard") {
      await page.getByRole("button", { name: /^Chat detail:/ }).click();
      await expect
        .element(page.getByRole("menuitem", { name: "Open in program" }))
        .not.toBeInTheDocument();
      await userEvent.keyboard("{Escape}");
    }
    await page.getByRole("button", { name: /^Chat actions/ }).click();
    await page.getByRole("menuitem", { name: /Open in program/ }).click();
    const returnButton = page.getByRole("button", { name: "Continue in Fox view" }).last();
    await expect.element(returnButton).toBeVisible();
    const tab = document.querySelector('[data-workspace-tab-strip] [aria-selected="true"]');
    expect(tab?.textContent?.trim()).toBe("Fix slug tests");
    await expect.element(page.getByTestId("composer-editor")).not.toBeVisible();

    await returnButton.click();
    await expect.element(returnButton).not.toBeInTheDocument();

    const editor = page.getByTestId("composer-editor");
    await expect.element(editor).toHaveFocus();
    await userEvent.keyboard("back in Fox{Enter}");
    await vi.waitFor(() =>
      expect(dispatchedCommands()).toContainEqual(
        expect.objectContaining({ type: "message.dispatch", text: "back in Fox" }),
      ),
    );
  },
);

it("sends a Codex follow-up on a cold Claude thread without compacting first", async () => {
  const thread = coldClaudeThread();
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    providers: [CLAUDE_PROVIDER, CODEX_PROVIDER],
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 2 for ${thread.id}.`)).toBeVisible();
  const compactAndSend = page.getByRole("button", { name: "Compact and send" });
  await expect.element(compactAndSend).toBeVisible();

  await page.getByRole("button", { name: /^Claude Opus 4\.6(,|$)/ }).click();
  // The picker lists only the active provider's models until you search.
  await userEvent.type(page.getByPlaceholder("Search models..."), "GPT-5.4");
  await page.getByRole("option", { name: "GPT-5.4", exact: false }).click();
  await expect.element(page.getByRole("button", { name: /^GPT-5\.4(,|$)/ })).toBeVisible();
  await expect.element(compactAndSend).not.toBeInTheDocument();
  // Picking a model leaves the composer's settings menu open.
  await userEvent.keyboard("{Escape}");

  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.type(editor, "keep going");
  await userEvent.keyboard("{Enter}");

  const messages = () =>
    dispatchedCommands().flatMap((command) =>
      command.type === "message.dispatch"
        ? [{ text: command.text, instanceId: command.modelSelection?.instanceId }]
        : [],
    );
  const sent = { text: "keep going", instanceId: CODEX_PROVIDER.instanceId };
  await vi.waitFor(() => expect(messages()).toContainEqual(sent));
  expect(messages()).toEqual([sent]);
});

it("the context meter drops Claude's limit when Codex is picked, before any message is sent", async () => {
  const thread = coldClaudeThread("thread-context-meter");
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    providers: [CLAUDE_PROVIDER, CODEX_PROVIDER],
  });
  await page.viewport(1400, 900);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`, () =>
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    }),
  );
  const toggleDetails = page.getByRole("button", { name: "Chat details" });
  await toggleDetails.click();
  const claudeContext = page.getByText("250k / 1m", { exact: true });
  await expect.element(claudeContext).toBeVisible();

  await page.getByRole("button", { name: /^Claude Opus 4\.6(,|$)/ }).click();
  await userEvent.type(page.getByPlaceholder("Search models..."), "GPT-5.4");
  await page.getByRole("option", { name: "GPT-5.4", exact: false }).click();
  await expect.element(page.getByText("Context handoff pending")).toBeVisible();
  if (toggleDetails.element().getAttribute("aria-expanded") !== "true") await toggleDetails.click();
  await expect.element(toggleDetails).toHaveAttribute("aria-expanded", "true");
  await expect.poll(() => document.querySelector("[data-thread-details-panel]")).not.toBeNull();
  await expect.element(claudeContext).not.toBeInTheDocument();
});

async function openBootstrapThread(codex: Record<string, unknown>) {
  const thread = { ...threadWithHistory("thread-bootstrap", 0), title: "New thread" };
  await using stack = new AsyncDisposableStack();
  stack.use(
    installFakeEnvironment([thread], { providers: [codex, CLAUDE_PROVIDER], acceptCommands: true }),
  );
  stack.use(await openApp(`/${ENVIRONMENT_ID}/${thread.id}`));
  return stack.move();
}

// `fox-app` in a folder makes one empty thread there on Codex, whether or not Codex is installed.
it("the empty thread the server made on Codex uses the agent that is set up", async () => {
  await using _app = await openBootstrapThread({
    ...CODEX_PROVIDER,
    installed: false,
    version: null,
    status: "error",
    auth: { status: "unknown" },
    message: "Codex CLI (`codex`) is not installed or not on PATH.",
    setup: { canAuthenticate: true, canInstall: true },
  });

  await expect.element(page.getByRole("button", { name: /Opus 4\.6/ })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: /^GPT-5\.4(,|$)/ }))
    .not.toBeInTheDocument();
  await expect.element(page.getByText(/Codex is not set up/)).not.toBeInTheDocument();

  // The first message goes to the agent the composer shows.
  const editor = page.getByTestId("composer-editor");
  // The send needs the project, which arrives with the shell snapshot.
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
  await userEvent.click(editor);
  await userEvent.keyboard("hello{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "message.dispatch",
        modelSelection: expect.objectContaining({ instanceId: CLAUDE_PROVIDER.instanceId }),
      }),
    ),
  );
});

it("keeps Codex while it is still being checked", async () => {
  // The first status before a check reads as not installed, but is not known yet.
  await using _app = await openBootstrapThread({
    ...CODEX_PROVIDER,
    installed: false,
    version: null,
    status: "warning",
    auth: { status: "unknown" },
  });

  await expect.element(page.getByRole("button", { name: /^GPT-5\.4(,|$)/ })).toBeVisible();
});

it("folds large logs containing thread links in both focused and redirected pastes", async () => {
  const thread = threadWithHistory("paste-thread-link", 1);
  using _environment = installFakeEnvironment([thread]);
  using _uploads = acceptAttachmentUploads();
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  const log = "retrying build job\n".repeat(2_000);
  const pasteLog = (target: Element, environment: string) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData(
      "text/plain",
      `see https://app.t3.codes/threads/${environment}/${thread.id}\n${log}`,
    );
    target.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
    );
  };
  pasteLog(editor.element(), ENVIRONMENT_ID);
  await expect.element(editor.getByText("pasted-text.txt")).toBeVisible();
  (editor.element() as HTMLElement).blur();
  pasteLog(document.body, "unavailable");
  await expect.element(editor.getByText("pasted-text-2.txt")).toBeVisible();
  expect(editor.element().textContent).not.toContain("retrying build job");
});

// ChatView calls this once per render, so its calls count the screen's renders.
vi.mock(import("~/components/ChatView.logic"), async (original) => {
  const logic = await original();
  return { ...logic, deriveTimelineWorking: vi.fn(logic.deriveTimelineWorking) };
});

it("a tool call's start and finish reach the timeline without rendering the chat screen", async () => {
  const history = threadWithHistory("tools", 1);
  const run = { ...history.runs[0]!, status: "running" as const, completedAt: null };
  const thread = {
    ...history,
    runs: [run],
    pendingBackgroundTasks: [
      {
        kind: "monitor" as const,
        taskId: "pull-request-watch:github.com/example/repo#1",
        description: "Watching pull request #1",
      },
    ],
  };
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByRole("button", { name: "Stop generation" })).toBeVisible();
  await expect.element(page.getByText(/Watching pull request #1/)).toBeVisible();
  const command = (id: string, ordinal: number, status: "running" | "completed") =>
    pushThreadEvent({
      id: EventId.make(`event-${id}-${status}`),
      type: "turn-item.updated",
      threadId: thread.id,
      occurredAt: thread.items[0]!.updatedAt,
      payload: {
        ...thread.items[0]!,
        id: TurnItemId.make(id),
        ordinal,
        status,
        completedAt: status === "completed" ? thread.items[0]!.updatedAt : null,
        type: "command_execution",
        input: id === "warm-up" ? "pwd" : `ls ${id}`,
        output: "",
        exitCode: status === "completed" ? 0 : null,
      } as never,
    } as never);

  const delivered = () =>
    appAtomRegistry
      .get(
        environmentThreadDetails.quietVisibleTurnItemsAtom(
          scopeThreadRef(ENVIRONMENT_ID, thread.id),
        ),
      )
      .map((row) => [row.item.id, row.item.status]);
  // The first tool row releases what the open thread still holds; the count starts after it.
  command("warm-up", 2, "running");
  command("warm-up", 2, "completed");
  await vi.waitFor(() => expect(delivered()).toContainEqual(["warm-up", "completed"]));
  await expect.element(page.getByText("pwd", { exact: true }).first()).toBeVisible();
  const renders = vi.mocked(deriveTimelineWorking);
  renders.mockClear();

  for (const [index, id] of ["first", "second"].entries()) {
    command(id, index + 3, "running");
    command(id, index + 3, "completed");
  }
  await vi.waitFor(() => expect(delivered()).toContainEqual(["second", "completed"]));
  await expect.element(page.getByText("ls second", { exact: true }).first()).toBeVisible();
  expect(renders, "ChatView rendered for a tool status change").not.toHaveBeenCalled();
});

const foxSymbol = (
  handle: string,
  name: string,
  path: string,
  line: number,
  rank: number,
  module: string,
) => ({ handle, name, kind: "function", path, file: path, line, rank, module });

/** What `fox map --json` 0.4.0 printed for a small Python project with a second worktree. */
const FOX_MAP: FoxMapResult = {
  version: 1,
  project: "shop",
  focus: null,
  modulesTotal: 2,
  modules: [
    { id: "src", files: 3, symbols: 4, rank: 0.99668307 },
    { id: "tests", files: 1, symbols: 2, rank: 0.00331693 },
  ],
  edges: [{ from: "tests", to: "src", calls: 2, certain: 2 }],
  symbols: [
    foxSymbol("c:e8", "total", "src/price.py", 1, 0.2635165, "src"),
    foxSymbol("c:e9", "label", "src/price.py", 7, 0.16154845, "src"),
    foxSymbol("c:e6", "checkout", "src/cart.py", 4, 0.11996241, "src"),
    foxSymbol("c:e7", "preview", "src/cart.py", 8, 0.11996241, "src"),
    foxSymbol("c:ea", "test_checkout", "tests/test_cart.py", 4, 0.00110564, "tests"),
    foxSymbol("c:eb", "test_preview", "tests/test_cart.py", 8, 0.00110564, "tests"),
  ],
  checkouts: [
    {
      name: "change-tax",
      branch: "change-tax",
      worktree: ".",
      current: true,
      dirty: false,
      changedFiles: 0,
      modules: [],
      agents: [],
    },
    {
      name: "gift-cards",
      branch: "gift-cards",
      worktree: "~/shop-gift",
      current: false,
      dirty: false,
      changedFiles: 1,
      modules: [{ id: "src", files: 1 }],
      agents: [],
    },
  ],
  coverage: { complete: true, notes: [] },
  stale: false,
};

async function openFoxMap(threadId: ThreadId) {
  const ref = scopeThreadRef(ENVIRONMENT_ID, threadId);
  await page.viewport(1280, 900);
  useFoxPanelStore.getState().select(ref, { view: "map" });
  useRightPanelStore.getState().open(ref, "fox");
  return openApp(`/${ENVIRONMENT_ID}/${threadId}`);
}

it("the Fox map leads from a module to its symbols' callers and to the thread that changes it", async () => {
  const here = threadWithHistory("tax", 1);
  const gift = { ...threadWithHistory("gift", 1), worktreePath: "/root/shop-gift" };
  using _environment = installFakeEnvironment([here, gift]);
  using _map = answerRpc(WS_METHODS.foxMap, () => Effect.succeed(FOX_MAP));
  const asked: CodeGraphInput[] = [];
  using _graph = answerRpc(WS_METHODS.projectsCodeGraph, (input: CodeGraphInput) => {
    asked.push(input);
    return Effect.succeed({
      version: 1,
      status: "ok",
      edges: [{ name: "checkout", path: "src/cart.py", line: 5, confidence: "certain" }],
      matches: [],
      stale: false,
    } satisfies CodeGraphResult);
  });
  await using app = await openFoxMap(here.id);

  await expect.element(page.getByText("This project has 2 modules.")).toBeVisible();
  const tiles = page.getByRole("group", { name: "Modules" });
  await tiles.getByRole("button", { name: /^src/ }).click();
  await userEvent.keyboard("{ArrowRight}{Enter}");
  await expect
    .element(tiles.getByRole("button", { name: /^tests/ }))
    .toHaveAttribute("aria-pressed", "true");
  const details = page.getByRole("region", { name: "Details of tests" });
  await expect.element(details.getByText("2 calls")).toBeVisible();
  await details.getByRole("button", { name: "src", exact: true }).click();

  await page.getByRole("button", { name: "total", exact: true }).click();
  await expect.element(page.getByText("src/cart.py:5")).toBeVisible();
  expect(asked[0]).toMatchObject({ symbol: "total", relation: "callers" });

  await page.getByRole("button", { name: "Map", exact: true }).click();
  await tiles.getByRole("button", { name: "gift-cards: open chat Thread gift" }).click();
  await vi.waitFor(() =>
    expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${gift.id}`),
  );
});

it("the Fox map says how many modules of a large project are not shown and lists the others", async () => {
  const thread = threadWithHistory("large", 1);
  using _environment = installFakeEnvironment([thread]);
  using _map = answerRpc(WS_METHODS.foxMap, () =>
    Effect.succeed({
      ...FOX_MAP,
      modulesTotal: 200,
      modules: Array.from({ length: 60 }, (_, index) => ({
        id: `src/module${index + 1}`,
        files: 2,
        symbols: 80 - index,
        rank: 1 / (index + 2),
      })),
      edges: [],
      symbols: [],
      checkouts: [],
      coverage: {
        complete: false,
        notes: [],
      },
    } satisfies FoxMapResult),
  );
  await using _app = await openFoxMap(thread.id);

  await expect.element(page.getByText("Showing 60 of 200 modules.")).toBeVisible();
  await page.getByRole("button", { name: /^List \d+ more modules/ }).click();
  await expect.element(page.getByRole("button", { name: /src\/module60/ })).toBeInTheDocument();
});

// regression: #65493
it("opening the sidebar sheet with its shortcut closes the composer model picker", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const thread = threadWithHistory("thread-65493", 1);
  using _environment = installFakeEnvironment([thread]);
  await page.viewport(700, 800);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const trigger = document.querySelector<HTMLElement>("[data-chat-provider-model-picker]");
  if (!trigger) throw new Error("composer model picker trigger missing");
  await userEvent.click(trigger);
  const search = page.getByPlaceholder("Search models...");
  await expect.element(search).toBeVisible();

  await userEvent.keyboard("{ControlOrMeta>}b{/ControlOrMeta}");
  await vi.waitFor(() =>
    expect(document.querySelector('[data-mobile="true"][data-open]')).not.toBeNull(),
  );
  await expect.element(search).not.toBeInTheDocument();
});

it("the palette makes a terminal pane full size, and a fifth split opens a tab", async () => {
  const thread = threadWithHistory("terminal-palette", 1);
  using _environment = installFakeEnvironment([thread]);
  const threadRef = { environmentId: ENVIRONMENT_ID, threadId: thread.id };
  const store = useTerminalUiStateStore.getState();
  using _drawer = { [Symbol.dispose]: () => store.clearTerminalUiState(threadRef) };
  store.newTerminal(threadRef, "term-1");
  for (const id of ["term-2", "term-3", "term-4"]) store.splitTerminal(threadRef, id);
  const readGroups = () =>
    selectThreadTerminalUiState(
      useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
      threadRef,
    ).terminalGroups;
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  focusTerminal(threadRef, "term-4");

  const runFromPalette = async (search: string, title: string) => {
    await vi.waitFor(() => expect(getTerminalFocusOwner()).toBe("drawer"));
    await userEvent.keyboard("{ControlOrMeta>}{Shift>}p{/Shift}{/ControlOrMeta}");
    await page.getByRole("dialog").getByRole("combobox").fill(search);
    await page
      .getByRole("option", { name: new RegExp(`^${title}`) })
      .first()
      .click();
  };
  await runFromPalette("terminal full-size", "Terminal: Full-size pane on or off");
  await vi.waitFor(() => expect(readGroups().map((group) => group.zoomed)).toEqual([true]));
  await runFromPalette("terminal split down", "Terminal: Split down");
  await vi.waitFor(() =>
    expect(readGroups().map((group) => group.terminalIds.length)).toEqual([4, 1]),
  );
});

it("keeps the prompt draft and shows a scrollable transcript grid in Terminal look", async () => {
  await import("~/index.css");
  await page.viewport(800, 760);
  const table = `| 言語 | Result | ${"Details".repeat(14)} | Files | Notes |\n| --- | --- | --- | --- | --- |\n| 日本語 | العربية | Passed | slug.js | Checked |`;
  const history = threadWithHistory("look-transcript", 1);
  const thread = {
    ...history,
    items: history.items.map((item) =>
      item.type === "assistant_message" ? { ...item, text: table } : item,
    ),
  };
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  try {
    const editor = page.getByTestId("composer-editor");
    await editor.click();
    await cdp().send("Input.insertText", { text: "Keep this draft" });
    await act(async () => updateClientSettings({ look: "terminal" }));
    expect(document.documentElement.dataset.appLook).toBe("terminal");
    await expect.element(editor).toHaveTextContent("Keep this draft");
    await vi.waitFor(() => {
      const grid = document.querySelector(".chat-markdown table");
      expect(grid?.querySelector("th")?.textContent).toBe("言語");
      const cell = grid?.querySelector("td:nth-child(2)");
      expect(cell?.textContent).toBe("العربية");
      expect(getComputedStyle(cell!).borderInlineEndStyle).toBe("solid");
      expect(getComputedStyle(cell!, "::before").content).toBe("none");
      const scroller = cell!.closest("[data-slot=scroll-area-viewport]")!;
      expect(scroller.scrollWidth).toBeGreaterThan(scroller.clientWidth);
    });
    const status = page.getByTestId("terminal-status");
    const model = status.getByRole("button", { name: "Model: GPT-5.4" });
    await expect.element(model).toHaveTextContent("GPT-5.4");
    (model.element() as HTMLButtonElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("dialog", { name: "Choose model" })).toBeVisible();
    await userEvent.keyboard("{Escape}");

    await status.getByRole("button", { name: /permissions: full access/i }).click();
    await expect.element(page.getByRole("menuitemradio", { name: "Full access" })).toBeVisible();
    await userEvent.keyboard("{Escape}");

    await page.getByRole("button", { name: "Folder: /workspace/render" }).click();
    await expect.element(page.getByRole("menuitem", { name: "Copy full path" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    expect(getComputedStyle(editor.element()).getPropertyValue("caret-shape")).toBe("block");
    await act(async () => updateClientSettings({ look: "monospace" }));
    await expect.element(editor).toHaveTextContent("Keep this draft");
  } finally {
    await act(async () => updateClientSettings({ look: "standard" }));
  }
});

it("exchanges the legacy monospace preference with older desktop shells", async () => {
  const setClientSettings = vi.fn(async () => {});
  using _bridge = stubGlobal("desktopBridge", {
    getClientSettings: async () => ({ monospaceChat: true }),
    setClientSettings,
  });
  const { persistence } = createLocalApi();
  expect(await persistence.getClientSettings()).toHaveProperty("look", "monospace");
  await persistence.setClientSettings({ ...DEFAULT_CLIENT_SETTINGS, look: "terminal" });
  expect(setClientSettings).toHaveBeenCalledWith(
    expect.objectContaining({ look: "terminal", monospaceChat: true }),
  );
});

function workspacePane(id: string) {
  return document.querySelector<HTMLElement>(`[data-pane="${id}"]`);
}

// oxlint-disable-next-line t3code/no-test-timeout-or-unreasoned-skip -- Exercises a shrinking and growing viewport before opening and dismissing the sheet.
it(
  "keeps the chat visible while the workspace panel gives up space and returns",
  { timeout: 40_000 },
  async () => {
    await page.viewport(1600, 900);
    const thread = threadWithHistory("workspace-panel-size", 1);
    using _environment = installFakeEnvironment([thread]);
    await using _app = await openTabsApp(`/${ENVIRONMENT_ID}/${thread.id}`);
    const composer = page.getByTestId("composer-editor");
    const split = page.getByRole("button", { name: "Split", exact: true });
    await split.click();
    await page.getByRole("menuitemcheckbox", { name: "Files", exact: true }).click();
    const files = page.getByRole("region", { name: "Files", exact: true });
    await expect.element(files).toBeVisible();
    await expect.element(files).toHaveFocus();
    const initialPane = files.element();
    const initialWidth = initialPane.getBoundingClientRect().width;
    expect(initialWidth).toBeGreaterThanOrEqual(320);
    expect(initialWidth).toBeLessThanOrEqual(420);

    for (const width of [1600, 1200, 1000, 800, 750, 640, 390, 640, 800, 1000, 1200, 1600]) {
      await page.viewport(width, 900);
      await expect.element(composer).toBeVisible();
      if (width <= 750) {
        await vi.waitFor(() => expect(workspacePane("beside")?.inert).toBe(true));
      }
    }
    await expect.element(files).toBeVisible();
    expect(files.element()).toBe(initialPane);
    expect(files.element().getBoundingClientRect().width).toBeCloseTo(initialWidth, 0);

    await files.getByRole("button", { name: "Maximize panel" }).click();
    await expect.element(composer).not.toBeVisible();
    await page.viewport(640, 900);
    await expect.element(composer).toBeVisible();
    await split.click();
    await page.getByRole("menuitemcheckbox", { name: "Files", exact: true }).click();
    const sheet = page.getByRole("dialog", { name: "Workspace panel" });
    await expect.element(sheet).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(workspacePane("beside")).toBeNull());
    await split.click();
    await page.getByRole("menuitemcheckbox", { name: "Files", exact: true }).click();
    await expect.element(sheet).toBeVisible();
    await page.elementLocator(sheet.element().parentElement!).click({ position: { x: 20, y: 80 } });
    await expect.element(composer).toBeVisible();
    await page.viewport(1600, 900);
    await vi.waitFor(() => expect(workspacePane("beside")).toBeNull());
  },
);

// oxlint-disable-next-line t3code/no-test-timeout-or-unreasoned-skip -- Exercises every pane kind at eleven successive browser viewport sizes.
it(
  "keeps the primary chat at every viewport for each workspace pane",
  { timeout: 90_000 },
  async () => {
    await page.viewport(1600, 900);
    const first = threadWithHistory("workspace-pane-matrix", 1);
    const second = threadWithHistory("workspace-pane-matrix-side-chat", 1);
    const project = scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID);
    const thread = scopeThreadRef(ENVIRONMENT_ID, first.id);
    const tabId = scopedThreadKey(thread);
    using _environment = installFakeEnvironment([first, second]);
    await using _app = await openTabsApp(`/${ENVIRONMENT_ID}/${first.id}`);
    const composer = page.getByTestId("composer-editor").first();
    await expect.element(composer).toBeVisible();
    const kinds = [
      "panel",
      "files",
      "changes",
      "ready",
      "plan",
      "output",
      "preview",
      "terminal",
      "chat",
    ] satisfies WorkspacePaneKind[];
    const rootStyle = document.documentElement.style;
    const oldFontSize = rootStyle.fontSize;
    using _font = {
      [Symbol.dispose]: () => {
        rootStyle.fontSize = oldFontSize;
      },
    };
    rootStyle.fontSize = "150%";
    for (const width of [1600, 1200, 1000, 800, 640, 390, 640, 800, 1000, 1200, 1600]) {
      await page.viewport(width, 900);
      for (const kind of kinds) {
        await act(() =>
          workspaceLayoutStore.getState().updateLayout((layout) =>
            updateWorkspaceTab(layout, project, tabId, (tab) => {
              const old = tab.panes.beside;
              const { side: _oldChat, ...panes } = tab.panes;
              const withoutChat = {
                ...tab,
                root: removePane(tab.root, "side") ?? "chat",
                panes,
                focusedPane: "chat",
              };
              const clear = old ? setWorkspaceSecondPane(withoutChat, old) : withoutChat;
              return kind === "chat"
                ? addWorkspacePalettePane(
                    clear,
                    "side",
                    { kind, thread: scopeThreadRef(ENVIRONMENT_ID, second.id) },
                    "horizontal",
                  )
                : setWorkspaceSecondPane(clear, { kind, thread });
            }),
          ),
        );
        await expect.element(composer).toBeVisible();
        const pane = workspacePane(kind === "chat" ? "side" : "beside")!;
        expect(pane).toBeTruthy();
        if (width <= 640) expect(pane.inert).toBe(true);
        if (width >= 1200) {
          expect(pane.inert).toBe(false);
          const paneWidth = pane.getBoundingClientRect().width;
          expect(paneWidth).toBeGreaterThanOrEqual(319.5);
          expect(workspacePane("chat")!.getBoundingClientRect().width).toBeGreaterThanOrEqual(
            419.5,
          );
          if (["files", "ready", "plan"].includes(kind))
            expect(paneWidth).toBeLessThanOrEqual(420.5);
        }
        expect(page.getByRole("dialog", { name: "Workspace panel" }).all()).toHaveLength(0);
      }
    }
  },
);

// oxlint-disable-next-line t3code/no-test-timeout-or-unreasoned-skip -- Opens two tabs, uses the divider and zoom, then remounts the app to verify storage.
it(
  "remembers keyboard divider widths and details across tabs and a narrow restart",
  { timeout: 45_000 },
  async () => {
    await page.viewport(1600, 900);
    const first = threadWithHistory("workspace-panel-width-first", 1);
    const second = threadWithHistory("workspace-panel-width-second", 1);
    using _environment = installFakeEnvironment([first, second]);
    const path = `/${ENVIRONMENT_ID}/${first.id}`;
    const split = page.getByRole("button", { name: "Split", exact: true });
    const choose = async (name: string) => {
      await split.click();
      await page.getByRole("menuitemcheckbox", { name, exact: true }).click();
    };
    const files = page.getByRole("region", { name: "Files", exact: true });
    const chat = page.getByTestId("composer-editor");
    const separator = page.getByRole("separator", { name: "Resize pane width" });
    const details = () =>
      page
        .elementLocator(document.querySelector('[data-workspace-pane="beside"] header')!)
        .getByRole("button", { name: "Chat details", exact: true });
    let customWidth = 0;
    {
      await using app = await openTabsApp(path);
      await choose("Files");
      await expect.element(files).toBeVisible();
      const width = () => files.element().getBoundingClientRect().width;
      const originalWidth = width();
      expect(separator.element().getBoundingClientRect().width).toBeGreaterThanOrEqual(8);
      (separator.element() as HTMLElement).focus();
      await userEvent.keyboard("{ArrowLeft}");
      expect(width()).toBeGreaterThan(originalWidth);
      await userEvent.keyboard("{End}");
      expect(width()).toBeCloseTo(320, 0);
      await separator.dblClick();
      expect(width()).toBeCloseTo(originalWidth, 0);
      (separator.element() as HTMLElement).focus();
      await userEvent.keyboard("{ArrowLeft}{ArrowLeft}{ArrowLeft}");
      customWidth = width();
      expect(document.querySelector("[data-thread-details-panel]")).toBeNull();
      (details().element() as HTMLElement).focus();
      await userEvent.keyboard("{Enter}");
      await expect.element(details()).toHaveAttribute("aria-expanded", "true");
      await expect.element(details()).toHaveFocus();
      expect(document.querySelectorAll("[data-thread-details-panel]")).toHaveLength(1);
      await files.getByRole("button", { name: "Maximize panel" }).click();
      await expect.element(chat).not.toBeVisible();
      await files.getByRole("button", { name: "Restore panel size" }).click();
      await expect.element(chat).toBeVisible();
      await app.router.navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: ENVIRONMENT_ID, threadId: second.id },
      });
      await choose("Changes");
      await expect
        .element(page.getByRole("region", { name: "Changes", exact: true }))
        .toBeVisible();
      await page.getByRole("tab", { name: first.title, exact: true }).click();
      await expect.element(files).toBeVisible();
      expect(width()).toBeCloseTo(customWidth, 0);
      await expect.element(details()).toHaveAttribute("aria-expanded", "true");
      const sidebarToggle = page.getByRole("button", { name: "Toggle main sidebar", exact: true });
      const sidebarState = () =>
        document.querySelector('[data-slot="sidebar"]')?.getAttribute("data-state");
      if (sidebarState() === "expanded") await sidebarToggle.click();
      expect(sidebarState()).toBe("collapsed");
      await page.viewport(800, 900);
      await expect.element(chat).toBeVisible();
      expect(workspacePane("chat")!.getBoundingClientRect().width).toBeGreaterThanOrEqual(419.5);
      await page.viewport(1600, 900);
    }
    await page.viewport(390, 860);
    workspaceLayoutStore.setState(workspaceLayoutStore.getInitialState());
    await useRightPanelStore.persist.rehydrate();
    await using _app = await openApp(path, () =>
      __setClientSettingsForTests({
        ...DEFAULT_CLIENT_SETTINGS,
        onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
      }),
    );
    const collapsedPrompt = page.getByRole("button", { name: "Expand composer", exact: true });
    await expect.element(collapsedPrompt).toBeVisible();
    expect(workspacePane("chat")?.inert).toBe(false);
    await vi.waitFor(() => expect(workspacePane("beside")?.inert).toBe(true));
    await expect
      .element(page.getByRole("dialog", { name: "Workspace panel" }))
      .not.toBeInTheDocument();
    await choose("Files");
    const sheet = page.getByRole("dialog", { name: "Workspace panel" });
    await expect.element(sheet.getByText("Back", { exact: true })).toBeVisible();
    await vi.waitFor(() =>
      expect(document.elementFromPoint(24, 24)?.closest('[data-slot="sheet-popup"]')).toBe(
        sheet.element(),
      ),
    );
    await expect.element(details()).toHaveAttribute("aria-expanded", "true");
    await details().click();
    await expect.element(details()).toHaveAttribute("aria-expanded", "false");
    await details().click();
    await expect.element(details()).toHaveAttribute("aria-expanded", "true");
    await expect.element(sheet).toBeVisible();
    await page.viewport(1600, 900);
    await expect.element(chat).toBeVisible();
    await expect.element(files).toBeVisible();
    expect(files.element().getBoundingClientRect().width).toBeCloseTo(customWidth, 0);
    const handle = separator.element() as HTMLElement;
    using _capture = vi.spyOn(handle, "setPointerCapture").mockImplementation(() => {});
    const start = handle.getBoundingClientRect().left + 4;
    const pointer = (type: string, clientX: number) =>
      act(() => {
        handle.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX }));
      });
    await pointer("pointerdown", start);
    await pointer("pointermove", start + customWidth - 280);
    expect(handle.firstElementChild?.classList.contains("bg-destructive!")).toBe(true);
    expect(files.element().getBoundingClientRect().width).toBeCloseTo(320, 0);
    await pointer("pointerup", start + customWidth - 280);
    await vi.waitFor(() => expect(workspacePane("beside")).toBeNull());
    await expect.element(chat).toBeVisible();
  },
);

it("opens terminal commands with the mouse and chooses the model with the keyboard", async () => {
  await page.viewport(1280, 900);
  const thread = threadWithHistory("terminal-commands", 1);
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText("Answer 0 for terminal-commands.")).toBeVisible();
  try {
    await act(async () => updateClientSettings({ look: "terminal" }));
    await page.getByRole("button", { name: "/ for commands" }).click();
    await vi.waitFor(() => {
      const commands = [...document.querySelectorAll("[data-composer-item-id]")].map((item) =>
        item.getAttribute("data-composer-item-id"),
      );
      expect(commands).toEqual(
        expect.arrayContaining(
          ["check", "detail", "info", "shell", "panel", "model"].map(
            (command) => `slash:${command}`,
          ),
        ),
      );
    });
    await userEvent.keyboard("model{ArrowDown}{Enter}");
    await expect.element(page.getByRole("dialog", { name: "Choose model" })).toBeVisible();
  } finally {
    await act(async () => updateClientSettings({ look: "standard" }));
  }
});

it("keeps the terminal chat list choice separate from the standard chat list", async () => {
  await page.viewport(1280, 900);
  const thread = threadWithHistory("terminal-chats", 1);
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const sidebar = () => document.querySelector('[data-slot="sidebar-wrapper"]');
  const initial = sidebar()?.getAttribute("data-sidebar-state");
  try {
    await act(async () => updateClientSettings({ look: "terminal" }));
    await vi.waitFor(() => expect(sidebar()?.getAttribute("data-sidebar-state")).toBe("collapsed"));
    await page.getByRole("button", { name: "Chats", exact: true }).click();
    await vi.waitFor(() => expect(sidebar()?.getAttribute("data-sidebar-state")).toBe("expanded"));
    await act(async () => updateClientSettings({ look: "standard" }));
    expect(sidebar()?.getAttribute("data-sidebar-state")).toBe(initial);
    await act(async () => updateClientSettings({ look: "terminal" }));
    expect(sidebar()?.getAttribute("data-sidebar-state")).toBe("expanded");
    await page.getByTestId("composer-editor").click();
    await userEvent.keyboard("{Control>}{b}{/Control}");
    await vi.waitFor(() => expect(sidebar()?.getAttribute("data-sidebar-state")).toBe("collapsed"));
  } finally {
    await act(async () => updateClientSettings({ look: "standard" }));
  }
});

it("places workspace terminal actions in the pane title bar", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("workspace-terminal-actions", 1);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openTabsApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await page.getByRole("button", { name: "Split", exact: true }).click();
  await page.getByRole("menuitemcheckbox", { name: "Terminal", exact: true }).click();
  const pane = page.getByRole("region", { name: "Terminal", exact: true });
  const action = pane.getByRole("button", { name: /^Split Terminal/ });
  await expect.element(action).toBeVisible();
  expect(action.element().closest("header")).not.toBeNull();
  expect(pane.element().querySelector("[data-floating-terminal-toolbar]")).toBeNull();
});

it("moves between a workspace terminal and the draft, including full size", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("workspace-directional-focus", 1);
  const keybindings = compileResolvedKeybindingsConfig([
    ...DEFAULT_KEYBINDINGS,
    { key: "ctrl+shift+arrowleft", command: "terminal.focusLeft" },
    { key: "ctrl+shift+arrowright", command: "terminal.focusRight" },
  ]);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true, keybindings });
  const snapshot = ({ threadId, terminalId, cwd }: TerminalOpenInput): TerminalSessionSnapshot => ({
    threadId,
    terminalId,
    cwd,
    worktreePath: null,
    status: "running",
    pid: 42,
    history: "",
    exitCode: null,
    exitSignal: null,
    label: "Terminal",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
  const writes: string[] = [];
  using _write = answerRpc(WS_METHODS.terminalWrite, (input: TerminalWriteInput) => {
    writes.push(input.data);
    return Effect.void;
  });
  let opened: TerminalSessionSnapshot | undefined;
  using _open = answerRpc(WS_METHODS.terminalOpen, (input: TerminalOpenInput) => {
    opened = snapshot(input);
    return Effect.succeed(opened);
  });
  using _attach = answerRpc(WS_METHODS.terminalAttach, () =>
    opened ? Stream.make({ type: "snapshot" as const, snapshot: opened }) : Stream.empty,
  );
  await using _app = await openTabsApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await page.getByRole("button", { name: "Split", exact: true }).click();
  await page.getByRole("menuitemcheckbox", { name: "Terminal", exact: true }).click();
  const editor = page.getByTestId("composer-editor");
  await editor.click();
  await insertText("draft");
  await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
  await userEvent.keyboard("{Control>}{Shift>}{ArrowRight}{/Shift}{/Control}");
  const terminal = page.getByLabelText("Terminal input", { exact: true });
  await expect.element(terminal).toHaveFocus();
  await act(async () => updateClientSettings({ terminalPrefixKey: "ctrl-b" }));
  try {
    await userEvent.keyboard("{Control>}b{/Control}");
    expect(page.getByText("Previous, next, or numbered tab").elements()).toEqual([]);
    await expect.element(page.getByText("Previous, next, or numbered tab")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByText("Previous, next, or numbered tab")).not.toBeInTheDocument();
    await userEvent.keyboard("{Control>}b{/Control}{Control>}b{/Control}");
    await vi.waitFor(() => expect(writes).toEqual(["\u0002"]));
    await userEvent.keyboard("{Control>}b{/Control}a");
    expect(writes).toEqual(["\u0002"]);
    await userEvent.keyboard("{Control>}b{/Control}z");
    await expect.element(editor).not.toBeVisible();
    await userEvent.keyboard("{Control>}b{/Control}h");
    await expect.element(editor).toHaveFocus();
    await expect.element(terminal).not.toBeVisible();
    await insertText("!");
    await expect.element(editor).toHaveTextContent("dra!ft");
  } finally {
    await act(async () => updateClientSettings({ terminalPrefixKey: "off" }));
  }
});

it("stacks a narrow terminal beside a chat, and keeps Split right literal", async () => {
  await import("~/index.css");
  await page.viewport(1400, 900);
  const thread = threadWithHistory("workspace-terminal-stack", 1);
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    keybindings: compileResolvedKeybindingsConfig([
      { key: "ctrl+shift+e", command: "terminal.split", when: "terminalFocus" },
    ]),
  });
  const opened = new Map<string, TerminalSessionSnapshot>();
  using _open = answerRpc(WS_METHODS.terminalOpen, (input: TerminalOpenInput) => {
    const snapshot: TerminalSessionSnapshot = {
      threadId: input.threadId,
      terminalId: input.terminalId,
      cwd: input.cwd,
      worktreePath: null,
      status: "running",
      pid: 42,
      history: "",
      exitCode: null,
      exitSignal: null,
      label: "Terminal",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    opened.set(input.terminalId, snapshot);
    return Effect.succeed(snapshot);
  });
  using _attach = answerRpc(WS_METHODS.terminalAttach, (input: { terminalId: string }) => {
    const snapshot = opened.get(input.terminalId);
    return snapshot ? Stream.make({ type: "snapshot" as const, snapshot }) : Stream.empty;
  });
  await using _app = await openTabsApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await page.getByRole("button", { name: "Split", exact: true }).click();
  await page.getByRole("menuitemcheckbox", { name: "Terminal", exact: true }).click();
  await expect.element(page.getByLabelText("Terminal input", { exact: true })).toBeVisible();
  const boxes = () =>
    [...document.querySelectorAll("[data-thread-terminal-drawer] [data-pane]")].map((pane) =>
      pane.getBoundingClientRect(),
    );
  await page.getByRole("button", { name: /^Split Terminal/ }).click();
  await vi.waitFor(() => expect(boxes()).toHaveLength(2));
  const [top, bottom] = boxes();
  expect(bottom!.top).toBeGreaterThanOrEqual(top!.bottom);
  expect(bottom!.width).toBe(top!.width);
  await vi.waitFor(() =>
    expect(document.activeElement?.closest("[data-pane]")).toBe(
      document.querySelector("[data-active-terminal]")?.closest("[data-pane]"),
    ),
  );
  await userEvent.keyboard("{Control>}{Shift>}e{/Shift}{/Control}");
  await vi.waitFor(() => expect(boxes()).toHaveLength(3));
  const rights = boxes().filter((box) => box.left > top!.left + 10);
  expect(rights).toHaveLength(1);
});

it("checks open panes in Split and closes the selected pane", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("workspace-split-checked", 1);
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openTabsApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const split = page.getByRole("button", { name: "Split", exact: true });
  const entry = page.getByRole("menuitemcheckbox", { name: "Files", exact: true });
  const pane = page.getByRole("region", { name: "Files", exact: true });
  await split.click();
  await expect.element(entry).toHaveAttribute("aria-checked", "false");
  await entry.click();
  await expect.element(pane).toBeVisible();
  await split.click();
  await expect.element(entry).toHaveAttribute("aria-checked", "true");
  await entry.click();
  await expect.element(pane).not.toBeInTheDocument();
});

it.each(["standard", "terminal"] as const)(
  "keeps chat menus and Settings solid in %s look",
  async (look) => {
    await import("~/index.css");
    await page.viewport(1400, 900);
    const thread = threadWithHistory("opaque-chat-menu", 1);
    using _environment = installFakeEnvironment([thread]);
    await using _app = await openTabsApp(`/${ENVIRONMENT_ID}/${thread.id}`);
    await act(async () => updateClientSettings({ look }));

    const opaque = (element: Element) => {
      const context = document.createElement("canvas").getContext("2d")!;
      context.fillStyle = getComputedStyle(element).backgroundColor;
      context.fillRect(0, 0, 1, 1);
      return context.getImageData(0, 0, 1, 1).data[3];
    };
    const title = page.getByRole("button", { name: /^Chat actions/ });
    const button = title.element() as HTMLElement;
    await userEvent.keyboard("{Shift}");
    button.focus();
    if (look === "terminal") expect(getComputedStyle(button).outlineOffset).toBe("-2px");
    await userEvent.keyboard("{Enter}");
    const menu = page.getByRole("menu");
    await expect.element(menu).toBeVisible();
    expect(opaque(menu.element())).toBe(255);
    await userEvent.keyboard("{Escape}");

    expect(document.querySelector('[data-slot="sidebar-wrapper"]')).toHaveAttribute(
      "data-sidebar-state",
      look === "terminal" ? "collapsed" : "expanded",
    );
    if (look === "terminal") {
      await page.getByRole("button", { name: "Chats", exact: true }).click();
    }
    const settings = page.getByRole("button", { name: "Settings", exact: true });
    if (look === "terminal") {
      await expect.element(settings).toHaveTextContent("Settings");
      await expect
        .element(page.getByRole("button", { name: "Usage", exact: true }))
        .toHaveTextContent("Usage");
    }
    await settings.click();
    const dialog = page.getByRole("dialog", { name: "Settings", exact: true });
    await expect.element(dialog).toBeVisible();
    expect(opaque(dialog.element())).toBe(255);
    await userEvent.keyboard("{Escape}");
    await expect.element(dialog).not.toBeInTheDocument();
    expect(document.querySelector('[data-slot="tooltip-popup"][data-open]')?.textContent).not.toBe(
      "Settings",
    );
  },
);

// oxlint-disable-next-line t3code/no-test-timeout-or-unreasoned-skip -- Passed in 20.4s in the isolated browser run.
it("switches, closes, reopens and creates workspace tabs at phone width", async () => {
  await page.viewport(390, 844);
  const first = threadWithHistory("phone-tab-first", 1);
  const second = threadWithHistory("phone-tab-second", 1);
  using _environment = installFakeEnvironment([first, second], { acceptCommands: true });
  await using app = await openTabsApp(`/${ENVIRONMENT_ID}/${first.id}`);
  await expect
    .element(page.getByRole("button", { name: "Workspace tabs" }))
    .toHaveTextContent(`${first.title} (1)`);
  await app.router.navigate({
    to: "/$environmentId/$threadId",
    params: {
      environmentId: ENVIRONMENT_ID,
      threadId: second.id,
    },
  });
  const menu = page.getByRole("button", { name: "Workspace tabs" });
  await expect.element(menu).toHaveTextContent(`${second.title} (2)`);
  await menu.click();
  await page.getByRole("menuitemradio", { name: first.title, exact: true }).click();
  await expect.element(menu).toHaveTextContent(`${first.title} (2)`);
  await menu.click();
  await page.getByRole("menuitem", { name: "Close", exact: true }).click();
  await expect.element(menu).toHaveTextContent(`${second.title} (1)`);
  await menu.click();
  await page.getByRole("menuitem", { name: "Reopen tab", exact: true }).click();
  await expect.element(menu).toHaveTextContent(`${first.title} (2)`);
  await menu.click();
  await page.getByRole("menuitem", { name: "New tab", exact: true }).click();
  await page.getByRole("menuitem", { name: "Chat", exact: true }).click();
  await expect.element(menu).toHaveTextContent("New chat (3)");
}, 30_000);

it("moves off a workspace tab closed by another window", async () => {
  await page.viewport(1400, 900);
  const first = threadWithHistory("remote-close-first", 1);
  const second = threadWithHistory("remote-close-second", 1);
  using _environment = installFakeEnvironment([first, second], { acceptCommands: true });
  await using app = await openTabsApp(`/${ENVIRONMENT_ID}/${first.id}`);
  const strip = page.getByRole("tablist", { name: "Workspace tabs" });
  await expect.element(strip.getByRole("tab", { name: first.title })).toBeVisible();
  const other = createWorkspaceLayoutStore(localStorage);
  other.getState().restore();
  const project = scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID);
  other
    .getState()
    .updateLayout((layout) =>
      openWorkspaceTab(layout, project, scopeThreadRef(ENVIRONMENT_ID, second.id)),
    );
  other
    .getState()
    .updateLayout((layout) =>
      closeWorkspaceTab(layout, project, scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, first.id))),
    );
  const publishStorage = () => {
    window.dispatchEvent(
      new StorageEvent("storage", {
        key: WORKSPACE_LAYOUT_STORAGE_KEY,
        storageArea: localStorage,
        newValue: localStorage.getItem(WORKSPACE_LAYOUT_STORAGE_KEY),
      }),
    );
  };
  publishStorage();
  await expect
    .poll(() => app.router.state.location.pathname)
    .toBe(`/${ENVIRONMENT_ID}/${second.id}`);
  await expect.element(strip.getByRole("tab", { name: first.title })).not.toBeInTheDocument();

  other
    .getState()
    .updateLayout((layout) =>
      closeWorkspaceTab(
        layout,
        project,
        scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, second.id)),
      ),
    );
  publishStorage();
  await expect.poll(() => app.router.state.location.pathname).toBe("/");
  await page.getByRole("button", { name: "Reopen tab", exact: true }).click();
  await expect
    .element(strip.getByRole("tab", { name: second.title, selected: true }))
    .toBeVisible();
});

it("the Cite shortcut quotes HTML preview text when the last input in the chat was a click", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("cite-preview", 1);
  const reply = thread.items[1]!;
  const html =
    injectHtmlRenderBootstrap(`<!doctype html><html><body style="margin:0;font:20px sans-serif"><span>Revenue</span><script>
    parent.postMessage({ loaded: true }, "*");
    addEventListener("message", ({ data }) => {
      if (data.params?.shortcuts?.some(({ key }) => key === "u")) parent.postMessage({ canCite: true }, "*");
    });
  </script></body></html>`);
  using _asset = answerRpc(WS_METHODS.assetsCreateUrl, () =>
    Effect.succeed({
      // The open comment swallows the query the app adds to the URL.
      relativeUrl: `data:text/html,${encodeURIComponent(`${html}${HTML_RENDER_SELECTION_SCRIPT}<!--`)}`,
      expiresAt: Number.MAX_SAFE_INTEGER,
    }),
  );
  using _environment = installFakeEnvironment(
    [
      {
        ...thread,
        items: [
          thread.items[0]!,
          {
            id: TurnItemId.make("cite-preview-render"),
            threadId: thread.id,
            runId: reply.runId,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            status: "completed",
            title: null,
            startedAt: reply.startedAt,
            completedAt: reply.completedAt,
            updatedAt: reply.updatedAt,
            type: "dynamic_tool",
            toolName: "mcp__t3-code__html_render",
            input: { title: "Chart", height: 200 },
            output: {
              structuredContent: {
                htmlRender: { attachmentId: "cite-preview.html", title: "Chart", height: 200 },
              },
              content: [],
            },
          },
          { ...reply, ordinal: 2 },
        ],
      },
    ],
    {
      keybindings: [
        ...DEFAULT_RESOLVED_KEYBINDINGS,
        {
          command: "chat.citeSelection",
          shortcut: {
            key: "u",
            ctrlKey: true,
            shiftKey: true,
            altKey: false,
            metaKey: false,
            modKey: false,
          },
        },
      ],
    },
  );
  let loaded = false;
  let canCite = false;
  const listener = new AbortController();
  using _listener = { [Symbol.dispose]: () => listener.abort() };
  window.addEventListener(
    "message",
    ({ data }) => {
      loaded ||= data?.loaded === true;
      canCite ||= data?.canCite === true;
    },
    { signal: listener.signal },
  );
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const chart = page.getByTitle("Chart");
  await expect.element(chart).toBeInTheDocument();
  // The frame loads lazily, once it is on screen.
  chart.element().scrollIntoView();
  await vi.waitFor(() => expect(loaded).toBe(true));
  await userEvent.click(page.getByText("ran the tests"));
  await userEvent.dblClick(chart, { position: { x: 20, y: 10 } });
  await expect
    .element(page.getByRole("button", { name: "Cite selection in composer" }))
    .toBeVisible();
  await vi.waitFor(() => expect(canCite).toBe(true));

  const windowFocused = new Promise((resolve) =>
    window.addEventListener("focus", resolve, { once: true }),
  );
  const chord = { modifiers: 10, key: "U", code: "KeyU", windowsVirtualKeyCode: 85 };
  {
    using _timers = fakeTimers();
    await cdp().send("Input.dispatchKeyEvent", { ...chord, type: "rawKeyDown" });
    await windowFocused;
    // ChatView refocuses the composer two frames after window focus.
    await act(() => {
      vi.advanceTimersToNextFrame();
      vi.advanceTimersToNextFrame();
    });
    await cdp().send("Input.dispatchKeyEvent", { ...chord, type: "keyUp" });
  }

  await expect.element(page.getByTestId("composer-editor")).toHaveTextContent("Revenue");
  // regression: #67468
  await expect.element(page.getByPlaceholder("Add an optional comment...")).toBeVisible();
});

it.each([
  { homeDirectory: "/workspace/render", envMode: "local" as const, warns: true },
  { homeDirectory: "/workspace/render", envMode: "worktree" as const, warns: false },
  { homeDirectory: "/workspace", envMode: "local" as const, warns: false },
])(
  "a new chat warns that agents can reach the home folder: $homeDirectory, $envMode",
  async ({ homeDirectory, envMode, warns }) => {
    using _environment = installFakeEnvironment([], { homeDirectory });
    const draftId = DraftId.make("draft-home-folder");
    useComposerDraftStore
      .getState()
      .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
        threadId: ThreadId.make("thread-home-folder"),
        envMode,
        workspaceExplicit: true,
      });
    await using _app = await openApp(`/draft/${draftId}`);
    await expect.element(page.getByTestId("composer-editor")).toBeVisible();
    await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
    const warning = page.getByText(/Your home folder is in this project/);
    if (!warns) return expect(warning.query()).toBeNull();
    await expect.element(warning).toBeVisible();
    await page.getByRole("button", { name: "Dismiss home folder warning" }).click();
    await expect.poll(() => warning.query()).toBeNull();
    await _app[Symbol.asyncDispose]();
    await using _again = await openApp(`/draft/${draftId}`);
    await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
    expect(warning.query()).toBeNull();
  },
);

/** One finished turn: a question, seven commands, the answer. */
function chatWithWork(name: string) {
  const chat = threadWithHistory(name, 1);
  const [question, answer] = chat.items;
  const commands = Array.from({ length: 7 }, (_, index) => ({
    ...question!,
    id: TurnItemId.make(`${name}-command-${index}`),
    ordinal: index + 1,
    type: "command_execution" as const,
    status: "completed" as const,
    input: `npm test part-${index}`,
    output: `one\ntwo\nthree\nfour\nmiddle of part-${index}\nsix\nseven\neight\nnine\n`,
    exitCode: 0,
  }));
  return {
    ...chat,
    items: [question!, ...commands, { ...answer!, ordinal: 8 }] as typeof chat.items,
  };
}

const restoring = (undo: () => void) => ({ [Symbol.dispose]: undo });
const conversation = () => document.querySelector("[data-assistant-citation-viewport]")!;
const shownCommands = () => document.querySelectorAll("[data-work-entry-id]").length;

it("offers each amount in the palette and keeps it for that chat", async () => {
  await page.viewport(1280, 900);
  const chat = chatWithWork("amount-one");
  const other = chatWithWork("amount-two");
  using _environment = installFakeEnvironment([chat, other]);
  await using app = await openApp(`/${ENVIRONMENT_ID}/${chat.id}`);
  using _detail = restoring(() => setChatDetail(scopeThreadRef(ENVIRONMENT_ID, chat.id), "brief"));
  await expect
    .element(page.getByRole("button", { name: "Chat detail: Answer first" }))
    .toBeVisible();
  expect(shownCommands()).toBe(0);
  const pick = async (words: string, title: string) => {
    // A request made before the palette has loaded is dropped.
    await vi.waitFor(async () => {
      await act(async () => openCommandPalette({ query: words }));
      expect(isCommandPaletteOpen()).toBe(true);
    });
    const first = page.getByRole("dialog").getByRole("option").first();
    await expect.element(first).toMatchTextContent(title);
    await first.click();
  };
  await pick("every step", "Chat detail: Every step");
  await vi.waitFor(() => expect(shownCommands()).toBe(7));
  expect(getClientSettings().chatDetail).toBe("brief");
  await act(() =>
    app.router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: ENVIRONMENT_ID, threadId: other.id },
    }),
  );
  await expect
    .element(page.getByRole("button", { name: "Chat detail: Answer first" }))
    .toBeVisible();
  await act(() =>
    app.router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: ENVIRONMENT_ID, threadId: chat.id },
    }),
  );
  await expect.element(page.getByRole("button", { name: "Chat detail: Every step" })).toBeVisible();
  await pick("answer first", "Chat detail: Answer first");
  await vi.waitFor(() => expect(shownCommands()).toBe(0));
});

it.each(
  AppLook.literals.flatMap((look) => ChatDetail.literals.map((detail) => [look, detail] as const)),
)("shows the %s look with %s", async (look, detail) => {
  await page.viewport(1280, 900);
  const chat = chatWithWork(`amount-${look}-${detail}`);
  using _environment = installFakeEnvironment([chat]);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${chat.id}`);
  using _detail = restoring(() =>
    act(async () => updateClientSettings({ look: "standard", chatDetail: "brief" })),
  );
  await act(async () => updateClientSettings({ look, chatDetail: detail }));
  await expect.element(page.getByText(/Answer 0 for amount/)).toBeVisible();
  expect(document.documentElement.dataset.appLook).toBe(look);
  await vi.waitFor(() => expect(shownCommands()).toBe(detail === "brief" ? 0 : 7));
  const text = conversation().textContent;
  expect(text.includes("middle of part-6")).toBe(detail === "everything");
  expect(layoutIssues(conversation())).toEqual([]);
});
