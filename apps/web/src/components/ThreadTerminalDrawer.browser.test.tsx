import { startTerminalRename } from "./terminal/terminalRenameStore";
import type { PaneLayout } from "../panes/paneTree";
import type { ThreadTerminalGroup } from "../types";
import {
  applyTerminalAttachStreamEvent,
  EMPTY_TERMINAL_SESSION_STATE,
} from "@t3tools/client-runtime/state/terminal";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { FilesystemEntryMetadata } from "@t3tools/contracts/filesystem";
import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import { TerminalProcessChangedError, type TerminalSummary } from "@t3tools/contracts/terminal";
import * as Cause from "effect/Cause";
import { compileResolvedKeybindingsConfig, DEFAULT_KEYBINDINGS } from "@t3tools/shared/keybindings";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type { GhosttyTerminalSurfaceOptions } from "@t3tools/terminal-ghostty/surface";
import { AppAtomRegistryProvider, appAtomRegistry } from "../rpc/atomRegistry";
import { useRightPanelStore } from "../rightPanelStore";
import { useTerminalUiStateStore } from "../terminalUiStateStore";
import { extractTerminalLinks } from "@t3tools/terminal-ghostty/links";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";
import { act, fakeTimers, render, stubGlobal } from "../../test/render";
import type { TerminalContextSelection } from "../lib/terminalContext";
import ThreadTerminalDrawer from "./ThreadTerminalDrawer";
import { toastManager } from "./ui/toast";

const fixture = vi.hoisted(() => ({
  statusByThreadId: new Map<string, "starting" | "running" | "exited">(),
  supportsConditionalWrites: true,
  pendingSurfaces: [] as Array<() => void>,
  emitFocusInput: false,
  typeIntoSurface: null as ((data: string) => void) | null,
  pressKey: null as ((event: KeyboardEvent) => boolean) | null,
  writes: [] as Array<{ threadId: string; data: string; expectedPid?: number }>,
  writeFramings: [] as Array<{
    plainWrite?: "start" | "continue" | "end" | "abort";
    bracketedPaste?: "start" | "continue" | "end" | "abort";
  }>,
  messages: [] as string[],
  resets: [] as string[],
  sharedGrids: [] as Array<{ cols: number; rows: number } | null>,
  resetSessions: () => {},
  terminalMetadata: (
    _environmentId: EnvironmentId,
  ): Atom.Atom<AsyncResult.AsyncResult<ReadonlyArray<TerminalSummary>>> =>
    Atom.make(AsyncResult.success([])),
  setMetadataPid: (_thread: ScopedThreadRef, _pid: number) => {},
  setSession: (
    _thread: ScopedThreadRef,
    _status: "closed" | "starting" | "running" | "error",
    _version: number,
    _generation?: number,
    _error?: string | null,
  ) => {},
  setPendingSession: (_thread: ScopedThreadRef) => {},
  setInterruptedCommand: (_thread: ScopedThreadRef, _command: string | undefined) => {},
  setStartFailed: (_thread: ScopedThreadRef, _failed: boolean) => {},
  sessionEvent: (
    _thread: ScopedThreadRef,
    _type: "snapshot" | "restarted" | "closed" | "output",
    _pid = 123,
    _options?: {
      readonly history?: string;
      readonly incremental?: boolean;
      readonly sessionGeneration?: string;
      readonly sequence?: number;
      readonly data?: string;
      readonly cols?: number;
      readonly rows?: number;
      readonly error?: string;
    },
  ) => {},
  surfaceOptions: [] as GhosttyTerminalSurfaceOptions[],
  surfaceMounts: [] as HTMLElement[],
  reportedSize: null as { cols: number; rows: number } | null,
  readOnly: false,
  resizeCommand: {},
  clearCommand: {},
  interruptedCommand: {},
  openCommand: {},
  answers: [] as unknown[],
  alternateScreen: false,
  localApi: null as {
    contextMenu: { show: (items: readonly { id: string }[]) => Promise<string | null> };
  } | null,
  jumps: [] as string[],
  pastes: [] as string[],
  dropTarget: "remote" as "local" | "remote",
  upload: (_input: {
    entry: { file: File };
    signal: AbortSignal;
    onProgress: (progress: number) => void;
  }): Promise<string> => Promise.reject(new Error("Unexpected upload")),

  runWrite: (_input?: {
    threadId: string;
    data: string;
    expectedPid?: number;
    plainWrite?: "start" | "continue" | "end" | "abort";
    bracketedPaste?: "start" | "continue" | "end" | "abort";
  }): Promise<{ _tag: "Success" } | AsyncResult.Failure<void, unknown>> =>
    Promise.resolve({ _tag: "Success" }),
  runResize: (_input: unknown): Promise<AsyncResult.AsyncResult<unknown, unknown>> =>
    Promise.resolve(AsyncResult.success(undefined)),
  metadata: new Map<
    string,
    Atom.Writable<AsyncResult.AsyncResult<FilesystemEntryMetadata | null>>
  >(),
}));

// Every other surface method is a no-op; `then` stays undefined so awaiting the surface resolves to it.
const createFakeSurface = (options: GhosttyTerminalSurfaceOptions): object =>
  new Proxy(
    {
      input: document.createElement("textarea"),
      focus: () => {
        if (fixture.emitFocusInput) options.onData("\u001b[I");
      },
      write: (data: string) => fixture.messages.push(data),
      resetAndWrite: (data: string) => fixture.resets.push(data),
      commandAt: () => ({ row: 4, text: () => "$ ls\none\ntwo", output: () => "one\ntwo" }),
      isAlternateScreen: () => fixture.alternateScreen,
      fittingGrid: { cols: 90, rows: 24 },
      paste: (text: string) => fixture.pastes.push(text),
      encodePaste: (text: string) => text,
      jumpToCommand: (direction: string) => fixture.jumps.push(direction),
      setSharedGrid: (grid: { cols: number; rows: number } | null) =>
        fixture.sharedGrids.push(grid),
      // The real surface re-reports its measured grid.
      resendSize: () => {
        const size = fixture.reportedSize;
        if (size) fixture.surfaceOptions.at(-1)!.onResize(size.cols, size.rows);
      },
    },
    {
      get: (target, key) =>
        key === "then" ? undefined : key in target ? Reflect.get(target, key) : () => undefined,
    },
  );
vi.mock("@t3tools/terminal-ghostty/surface", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@t3tools/terminal-ghostty/surface")>()),
  GhosttyTerminalSurface: {
    create: (mount: HTMLElement, options: GhosttyTerminalSurfaceOptions) =>
      new Promise((resolve) => {
        fixture.surfaceOptions.push(options);
        fixture.surfaceMounts.push(mount);
        fixture.pendingSurfaces.push(() => {
          fixture.typeIntoSurface = options.onData;
          fixture.pressKey = options.beforeKey ?? null;
          resolve(createFakeSurface(options));
        });
      }),
  },
}));
vi.mock("../state/terminalSessions", async () => {
  const Atom = await import("effect/reactivity/Atom");
  // A strong map, not Atom.family: a family holds weakly, so a GC could hand setSession a new atom.
  const summary = (threadId: ThreadId, pid: number) => ({
    threadId,
    terminalId: "term-1",
    cwd: "/repo",
    worktreePath: null,
    status: "running" as const,
    pid,
    exitCode: null,
    exitSignal: null,
    hasRunningSubprocess: false,
    label: "Terminal 1",
    updatedAt: "2026-11-15T00:00:00.000Z",
  });
  const makeSession = (threadId: ThreadId) =>
    Atom.make<typeof EMPTY_TERMINAL_SESSION_STATE>({
      ...EMPTY_TERMINAL_SESSION_STATE,
      summary: summary(threadId, 123),
      pid: 123,
      supportsConditionalWrites: fixture.supportsConditionalWrites,
      status: fixture.statusByThreadId.get(threadId) ?? "closed",
      version: 1,
    }).pipe(Atom.keepAlive);
  let sessions = new Map<string, ReturnType<typeof makeSession>>();
  let pendingSnapshots = new Map<string, typeof EMPTY_TERMINAL_SESSION_STATE>();
  const session = (environmentId: EnvironmentId, threadId: ThreadId) => {
    const key = JSON.stringify([environmentId, threadId]);
    const atom = sessions.get(key) ?? makeSession(threadId);
    sessions.set(key, atom);
    return atom;
  };
  fixture.resetSessions = () => {
    sessions = new Map();
    pendingSnapshots = new Map();
  };
  const metadata = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make<AsyncResult.AsyncResult<ReadonlyArray<TerminalSummary>>>(
      AsyncResult.waiting(AsyncResult.success([])),
    ).pipe(Atom.keepAlive),
  );
  fixture.terminalMetadata = metadata;
  fixture.setMetadataPid = (thread, pid) =>
    appAtomRegistry.set(
      metadata(thread.environmentId),
      AsyncResult.waiting(AsyncResult.success([summary(thread.threadId, pid)])),
    );
  fixture.setSession = (thread, status, version, generation, error = null) => {
    appAtomRegistry.set(session(thread.environmentId, thread.threadId), {
      ...EMPTY_TERMINAL_SESSION_STATE,
      status,
      version,
      error,
      ...(generation === undefined
        ? {}
        : { output: { ...EMPTY_TERMINAL_SESSION_STATE.output, generation } }),
    });
  };
  fixture.setInterruptedCommand = (thread, command) => {
    const atom = session(thread.environmentId, thread.threadId);
    const current = appAtomRegistry.get(atom);
    appAtomRegistry.set(atom, {
      ...current,
      summary: {
        ...summary(thread.threadId, 123),
        ...(command === undefined ? {} : { interruptedCommand: command }),
      },
    });
  };
  fixture.setStartFailed = (thread, failed) => {
    const atom = session(thread.environmentId, thread.threadId);
    const status = failed ? "error" : "running";
    appAtomRegistry.set(atom, {
      ...appAtomRegistry.get(atom),
      status,
      summary: { ...summary(thread.threadId, 123), status },
    });
  };
  fixture.setPendingSession = (thread) => {
    const key = JSON.stringify([thread.environmentId, thread.threadId]);
    const atom = session(thread.environmentId, thread.threadId);
    const current = appAtomRegistry.get(atom);
    if (current.version > 0) pendingSnapshots.set(key, current);
    appAtomRegistry.set(atom, {
      ...EMPTY_TERMINAL_SESSION_STATE,
      status: "running",
      version: 0,
    });
  };
  // oxlint-disable-next-line typescript/no-useless-default-assignment -- the fixture's declared sessionEvent signature makes pid optional, so the implementation keeps the same default
  fixture.sessionEvent = (thread, type, pid = 123, options = {}) => {
    const key = JSON.stringify([thread.environmentId, thread.threadId]);
    const atom = session(thread.environmentId, thread.threadId);
    const current = pendingSnapshots.get(key) ?? appAtomRegistry.get(atom);
    pendingSnapshots.delete(key);
    appAtomRegistry.set(atom, {
      ...current,
      ...applyTerminalAttachStreamEvent(current, {
        threadId: thread.threadId,
        terminalId: "term-1",
        ...(type === "closed"
          ? { type }
          : type === "output"
            ? {
                type,
                data: options.data ?? "",
                ...(options.sequence === undefined ? {} : { sequence: options.sequence }),
              }
            : {
                type,
                snapshot: {
                  threadId: thread.threadId,
                  terminalId: "term-1",
                  cwd: "/repo",
                  worktreePath: null,
                  status: "running",
                  pid,
                  supportsConditionalWrites: fixture.supportsConditionalWrites,
                  history: options.history ?? "",
                  ...(options.incremental === undefined
                    ? {}
                    : { incremental: options.incremental }),
                  ...(options.sessionGeneration === undefined
                    ? {}
                    : { sessionGeneration: options.sessionGeneration }),
                  ...(options.sequence === undefined ? {} : { sequence: options.sequence }),
                  ...(options.cols === undefined ? {} : { cols: options.cols }),
                  ...(options.rows === undefined ? {} : { rows: options.rows }),
                  ...(options.error === undefined ? {} : { error: options.error }),
                  exitCode: null,
                  exitSignal: null,
                  label: "Terminal 1",
                  updatedAt: "2026-11-15T00:00:00.000Z",
                },
              }),
      }),
    });
  };
  return {
    canCloseStopProgram: () => false,
    attachedTerminalSessionAtom: (environmentId: EnvironmentId, terminal: { threadId: ThreadId }) =>
      session(environmentId, terminal.threadId),
  };
});
vi.mock("../state/session", () => ({
  useEnvironmentScope: () => !fixture.readOnly,
  readEnvironmentScope: () => !fixture.readOnly,
}));
vi.mock("../state/use-atom-command", () => ({
  useAtomCommand:
    (command: object) =>
    async (args: {
      input: {
        threadId: string;
        data?: string;
        expectedPid?: number;
        plainWrite?: "start" | "continue" | "end" | "abort";
        bracketedPaste?: "start" | "continue" | "end" | "abort";
      };
    }) => {
      if (command === fixture.resizeCommand) return fixture.runResize(args);
      if (command === fixture.interruptedCommand || command === fixture.openCommand)
        fixture.answers.push(args.input);
      if (command === fixture.clearCommand) fixture.writes.push({ ...args.input, data: "CLEAR" });
      if (args.input.data !== undefined) {
        const { threadId, data, expectedPid, plainWrite, bracketedPaste } = args.input;
        fixture.writes.push({
          threadId,
          data,
          ...(expectedPid === undefined ? {} : { expectedPid }),
        });
        fixture.writeFramings.push({
          ...(plainWrite === undefined ? {} : { plainWrite }),
          ...(bracketedPaste === undefined ? {} : { bracketedPaste }),
        });
        return fixture.runWrite({
          threadId,
          data,
          ...(expectedPid === undefined ? {} : { expectedPid }),
          ...(plainWrite === undefined ? {} : { plainWrite }),
          ...(bracketedPaste === undefined ? {} : { bracketedPaste }),
        });
      }
      return { _tag: "Success" };
    },
}));
// The commands are replaced above; importing their runtime would connect a client.
vi.mock("../state/server", async () => {
  const Atom = await import("effect/reactivity/Atom");
  const config = Atom.make({
    terminalSizeTakeOver: true,
    settings: {},
    environment: { platform: { os: "linux" } },
  });
  return {
    serverEnvironment: { configValueAtom: () => config },
    themeServerEnvironmentThemesAtom: Atom.make([]),
  };
});
vi.mock("../state/terminal", () => ({
  terminalEnvironment: {
    write: {},
    resize: fixture.resizeCommand,
    clear: fixture.clearCommand,
    interruptedCommand: fixture.interruptedCommand,
    open: fixture.openCommand,
    metadata: ({ environmentId }: { environmentId: EnvironmentId }) =>
      fixture.terminalMetadata(environmentId),
  },
}));
vi.mock("./terminal/terminalFileDrop", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./terminal/terminalFileDrop")>();
  return {
    ...actual,
    resolveTerminalFile: (input: Parameters<typeof actual.resolveTerminalFile>[0]) =>
      fixture.dropTarget === "local" ? actual.resolveTerminalFile(input) : fixture.upload(input),
  };
});
vi.mock("./chat/localBackendPath", () => ({
  readFolderDropTarget: () => fixture.dropTarget,
  resolveBackendPath: async (path: string) => path,
}));
vi.mock("../state/preview", () => ({ previewEnvironment: { open: {} } }));
vi.mock("../state/projects", async () => {
  const { Atom, AsyncResult } = await import("effect/reactivity");
  return {
    projectEnvironment: {
      fileMetadata: ({
        environmentId,
        input,
      }: {
        environmentId: string;
        input: { path: string };
      }) => {
        const key = JSON.stringify([environmentId, input.path]);
        let atom = fixture.metadata.get(key);
        if (!atom) {
          atom = Atom.make<AsyncResult.AsyncResult<FilesystemEntryMetadata | null>>(
            AsyncResult.success(null),
          );
          fixture.metadata.set(key, atom);
        }
        return atom;
      },
    },
  };
});
vi.mock("../editorPreferences", () => ({ useOpenInPreferredEditor: () => () => {} }));
vi.mock("./preview/openTerminalLinkInPreview", () => ({ openTerminalLinkInPreview: () => {} }));
vi.mock("~/localApi", () => ({ readLocalApi: () => fixture.localApi }));
vi.mock("../hooks/useSettings", async () => {
  const { DEFAULT_CLIENT_SETTINGS } = await import("@t3tools/contracts/settings");
  return {
    useClientSettings: <T,>(select: (settings: typeof DEFAULT_CLIENT_SETTINGS) => T) =>
      select(DEFAULT_CLIENT_SETTINGS),
    ensureClientSettingsHydrated: async () => {},
    getClientSettings: () => DEFAULT_CLIENT_SETTINGS,
  };
});

function Drawer(props: {
  mode?: "drawer" | "panel";
  threadRef: ScopedThreadRef;
  cwd?: string;
  visible?: boolean;
  onCloseTerminal: (terminalId: string, threadRef?: ScopedThreadRef) => void;
  keybindings?: ResolvedKeybindingsConfig;
  terminalIds?: string[];
  activeTerminalId?: string;
  onActiveTerminalChange?: (terminalId: string) => void;
  onAddTerminalContext?: (selection: TerminalContextSelection) => void;
  onRenameTerminal?: (terminalId: string, name: string) => void;
  terminalGroup?: Omit<ThreadTerminalGroup, "id" | "terminalIds">;
  terminalGroups?: ThreadTerminalGroup[];
  onDropPaneBetweenGroups?: NonNullable<
    React.ComponentProps<typeof ThreadTerminalDrawer>["onDropPaneBetweenGroups"]
  >;
  onMovePaneToTab?: NonNullable<
    React.ComponentProps<typeof ThreadTerminalDrawer>["onMovePaneToTab"]
  >;
  onPaneLayoutChange?: (groupId: string, layout: PaneLayout) => void;
}) {
  const terminalIds = props.terminalIds ?? ["term-1"];
  const activeTerminalId = props.activeTerminalId ?? "term-1";
  return (
    <ThreadTerminalDrawer
      mode={props.mode ?? "drawer"}
      threadRef={props.threadRef}
      threadId={props.threadRef.threadId}
      cwd={props.cwd ?? "/repo"}
      height={240}
      terminalIds={terminalIds}
      activeTerminalId={activeTerminalId}
      terminalGroups={
        props.terminalGroups ?? [{ id: "group-1", terminalIds, ...props.terminalGroup }]
      }
      {...(props.onDropPaneBetweenGroups
        ? { onDropPaneBetweenGroups: props.onDropPaneBetweenGroups }
        : {})}
      {...(props.onMovePaneToTab ? { onMovePaneToTab: props.onMovePaneToTab } : {})}
      activeTerminalGroupId="group-1"
      onSplitTerminal={() => {}}
      onPaneLayoutChange={props.onPaneLayoutChange ?? (() => {})}
      onNewTerminal={() => {}}
      onActiveTerminalChange={props.onActiveTerminalChange ?? (() => {})}
      onCloseTerminal={props.onCloseTerminal}
      onHeightChange={() => {}}
      onAddTerminalContext={props.onAddTerminalContext ?? (() => {})}
      keybindings={props.keybindings ?? []}
      {...(props.onRenameTerminal ? { onRenameTerminal: props.onRenameTerminal } : {})}
      {...(props.visible === undefined ? {} : { visible: props.visible })}
    />
  );
}

function setup(originalStatus: "starting" | "running" | "exited" = "exited") {
  fixture.resetSessions();
  const original: ScopedThreadRef = {
    environmentId: EnvironmentId.make(`environment-a-${expect.getState().currentTestName}`),
    threadId: ThreadId.make("thread-a"),
  };
  const other: ScopedThreadRef = {
    environmentId: EnvironmentId.make(`environment-b-${expect.getState().currentTestName}`),
    threadId: ThreadId.make("thread-b"),
  };
  fixture.statusByThreadId = new Map([
    [original.threadId, originalStatus],
    [other.threadId, "running"],
  ]);
  fixture.pendingSurfaces = [];
  fixture.emitFocusInput = false;
  fixture.typeIntoSurface = null;
  fixture.pressKey = null;
  fixture.writes = [];
  fixture.writeFramings = [];
  fixture.messages = [];
  fixture.resets = [];
  fixture.sharedGrids = [];
  fixture.surfaceOptions = [];
  fixture.surfaceMounts = [];
  fixture.reportedSize = null;
  fixture.readOnly = false;
  fixture.runResize = () => Promise.resolve(AsyncResult.success(undefined));
  fixture.runWrite = () => Promise.resolve({ _tag: "Success" });
  fixture.supportsConditionalWrites = true;
  fixture.dropTarget = "remote";
  fixture.metadata.clear();
  useRightPanelStore.setState(useRightPanelStore.getInitialState());
  useTerminalUiStateStore.setState(useTerminalUiStateStore.getInitialState());
  return { original, other };
}

it("runs an interrupted command only when asked", async () => {
  const { original } = setup("running");
  fixture.answers = [];
  fixture.setInterruptedCommand(original, "pnpm dev");
  await using screen = await render(
    <AppAtomRegistryProvider>
      <Drawer threadRef={original} onCloseTerminal={() => {}} />
    </AppAtomRegistryProvider>,
  );
  await expect.element(screen.getByText("pnpm dev was running")).toBeVisible();
  expect(fixture.answers).toEqual([]);
  await screen.getByRole("button", { name: "Run again" }).click();
  expect(fixture.answers).toEqual([
    { threadId: original.threadId, terminalId: "term-1", action: "run" },
  ]);
  fixture.setInterruptedCommand(original, undefined);
  await expect.element(screen.getByText("pnpm dev was running")).not.toBeInTheDocument();
});

it("offers a new try when a terminal could not open", async () => {
  const { original } = setup("running");
  fixture.answers = [];
  await using screen = await render(
    <AppAtomRegistryProvider>
      <Drawer threadRef={original} onCloseTerminal={() => {}} />
    </AppAtomRegistryProvider>,
  );
  const button = screen.getByRole("button", { name: "Try again" });
  // The connection to the server can fail too, and comes back by itself.
  await expect.element(button).not.toBeInTheDocument();
  fixture.setStartFailed(original, true);
  await button.click();
  expect(fixture.answers).toEqual([
    expect.objectContaining({ threadId: original.threadId, terminalId: "term-1" }),
  ]);
  fixture.setStartFailed(original, false);
  await expect.element(button).not.toBeInTheDocument();
});

it("accepts focus reports when a terminal finishes loading while focused", async () => {
  const { other: threadRef } = setup();
  fixture.emitFocusInput = true;
  await using _screen = await render(<Drawer threadRef={threadRef} onCloseTerminal={() => {}} />);
  const mount = fixture.surfaceMounts.at(-1)!;
  mount.focus();
  expect(mount.ownerDocument.activeElement).toBe(mount);
  await act(async () => {
    fixture.pendingSurfaces.shift()?.();
  });
  await vi.waitFor(() =>
    expect(fixture.writes).toContainEqual(expect.objectContaining({ data: "\u001b[I" })),
  );
});

it("closes an exited terminal on its own thread after navigating to one reusing its ID", async () => {
  const { original, other } = setup();
  const onCloseTerminal = vi.fn();
  await using screen = await render(
    <Drawer threadRef={original} onCloseTerminal={onCloseTerminal} />,
  );
  using _timers = fakeTimers();
  // The exit is seen once the surface loads, and its close waits for the next task.
  await act(async () => {
    fixture.pendingSurfaces.shift()?.();
  });
  await screen.rerender(<Drawer threadRef={other} onCloseTerminal={onCloseTerminal} />);
  await act(async () => {
    vi.runOnlyPendingTimers();
  });
  expect(onCloseTerminal.mock.calls).toEqual([["term-1", original, { exited: true }]]);
});

// Thread navigation defaults have no `!terminalFocus`, so they apply in a focused terminal.
it("hands thread navigation shortcuts from a focused terminal back to the app", async () => {
  const { other: threadRef } = setup();
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
  useRightPanelStore.getState().openBrowser(threadRef, null);
  await using _screen = await render(
    <Drawer
      threadRef={threadRef}
      onCloseTerminal={() => {}}
      keybindings={compileResolvedKeybindingsConfig([
        ...DEFAULT_KEYBINDINGS,
        { key: "ctrl+r", command: "thread.next", when: "!previewOpen" },
        { key: "ctrl+g", command: "thread.previous", when: "terminalOpen" },
      ])}
    />,
  );
  await act(async () => {
    fixture.pendingSurfaces.shift()?.();
  });
  const terminalHandles = (key: string, code: string, shiftKey = true) =>
    fixture.surfaceOptions
      .at(-1)!
      .beforeKey(new KeyboardEvent("keydown", { key, code, ctrlKey: true, shiftKey }));

  expect([terminalHandles("{", "BracketLeft"), terminalHandles("}", "BracketRight")]).toEqual([
    false,
    false,
  ]);
  expect(terminalHandles("C", "KeyC")).toBe(true);
  // Sidebar sees the open preview and the closed drawer and rejects these, so the shell keeps them.
  expect([terminalHandles("r", "KeyR", false), terminalHandles("g", "KeyG", false)]).toEqual([
    true,
    true,
  ]);
});

it("sends the command under the pointer to the chat with its line numbers", async () => {
  const { other: threadRef } = setup("running");
  const onAddTerminalContext = vi.fn();
  const show = vi.fn(async (_items: readonly { id: string }[]) => "send-command-to-chat");
  fixture.localApi = { contextMenu: { show } };
  await using _screen = await render(
    <Drawer
      threadRef={threadRef}
      onCloseTerminal={() => {}}
      onAddTerminalContext={onAddTerminalContext}
    />,
  );
  await act(async () => {
    fixture.pendingSurfaces.shift()?.();
  });
  fixture.surfaceOptions.at(-1)!.onContextMenu?.(new MouseEvent("contextmenu"));
  await vi.waitFor(() =>
    expect(onAddTerminalContext.mock.calls).toEqual([
      [
        expect.objectContaining({
          terminalId: "term-1",
          lineStart: 5,
          lineEnd: 7,
          text: "$ ls\none\ntwo",
        }),
      ],
    ]),
  );
  expect(show.mock.calls[0]![0].map((item) => item.id)).toContain("copy-command-output");
  fixture.localApi = null;
});

it("keeps message drafts separate when leaving and reopening terminals", async () => {
  const { original, other } = setup("running");
  fixture.localApi = { contextMenu: { show: async () => "write-message" } };
  const drawer = (threadRef: ScopedThreadRef) => (
    <Drawer threadRef={threadRef} onCloseTerminal={() => {}} />
  );
  try {
    await using screen = await render(drawer(original));
    const openMessage = () =>
      act(async () => {
        fixture.pendingSurfaces.shift()?.();
        await Promise.resolve();
        fixture.surfaceOptions.at(-1)!.onContextMenu?.(new MouseEvent("contextmenu"));
      });
    await openMessage();
    const editor = screen.getByRole("textbox", { name: "Terminal message" });
    await expect.element(editor).toBeVisible();
    await userEvent.fill(editor, "first draft");
    await userEvent.keyboard("{Escape}");
    await expect.element(editor).not.toBeInTheDocument();
    await screen.rerender(drawer(other));
    await openMessage();
    await expect.element(editor).toHaveValue("");
    await userEvent.fill(editor, "second draft");
    await screen.rerender(drawer(original));
    await openMessage();
    await expect.element(editor).toHaveValue("first draft");
  } finally {
    fixture.localApi = null;
  }
});

it("jumps between commands with the default shortcuts", async () => {
  const { other: threadRef } = setup("running");
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
  fixture.jumps = [];
  await using _screen = await render(
    <Drawer
      threadRef={threadRef}
      onCloseTerminal={() => {}}
      keybindings={compileResolvedKeybindingsConfig(DEFAULT_KEYBINDINGS)}
    />,
  );
  await act(async () => {
    fixture.pendingSurfaces.shift()?.();
  });
  const press = (key: string) =>
    fixture.surfaceOptions
      .at(-1)!
      .beforeKey(new KeyboardEvent("keydown", { key, code: key, ctrlKey: true, shiftKey: true }));
  expect([press("ArrowUp"), press("ArrowDown")]).toEqual([false, false]);
  expect(fixture.jumps).toEqual(["previous", "next"]);
});

it("refocuses and selects the find query when the find shortcut is pressed inside the find bar", async () => {
  const { other: threadRef } = setup();
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
  await using _screen = await render(<Drawer threadRef={threadRef} onCloseTerminal={() => {}} />);
  await act(async () => {
    fixture.pendingSurfaces.shift()?.();
  });
  const findShortcut = () =>
    new KeyboardEvent("keydown", {
      key: "F",
      code: "KeyF",
      ctrlKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
  await act(async () => {
    fixture.surfaceOptions.at(-1)!.beforeKey(findShortcut());
  });
  const input = document.querySelector<HTMLInputElement>('input[aria-label="Find in terminal"]')!;
  await userEvent.type(input, "needle");
  const next = document.querySelector<HTMLButtonElement>('button[aria-label="Next match"]')!;
  next.focus();

  const event = findShortcut();
  await act(async () => {
    next.dispatchEvent(event);
  });

  expect(event.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(input);
  expect([input.value, input.selectionStart, input.selectionEnd]).toEqual(["needle", 0, 6]);
});

it("only activates terminal paths confirmed to exist on their environment", async () => {
  const { other: threadRef } = setup();
  const key = (path: string) => JSON.stringify([threadRef.environmentId, path]);
  const pending = Atom.make<AsyncResult.AsyncResult<FilesystemEntryMetadata | null>>(
    AsyncResult.initial(),
  );
  fixture.metadata.set(key("/repo/src/main.ts"), pending);
  fixture.metadata.set(
    key("/repo/src/…notes.ts"),
    Atom.make<AsyncResult.AsyncResult<FilesystemEntryMetadata | null>>(
      AsyncResult.success<FilesystemEntryMetadata | null>({ kind: "file" }),
    ),
  );
  fixture.metadata.set(
    key("/repo/src"),
    Atom.make<AsyncResult.AsyncResult<FilesystemEntryMetadata | null>>(
      AsyncResult.success<FilesystemEntryMetadata | null>({ kind: "directory" }),
    ),
  );
  await using screen = await render(
    <AppAtomRegistryProvider>
      <Drawer threadRef={threadRef} onCloseTerminal={() => {}} />
    </AppAtomRegistryProvider>,
  );
  await act(async () => {
    fixture.pendingSurfaces.shift()?.();
  });
  const canActivate = (text: string) => fixture.surfaceOptions.at(-1)!.canActivateLink!(text);
  const validate = (text: string) => fixture.surfaceOptions.at(-1)!.validateLink!(text);
  const hover = (text: string | null, ...fallbacks: string[]) =>
    act(() => fixture.surfaceOptions.at(-1)!.onLinkHover!(text, ...fallbacks));

  expect(canActivate("https://example.com")).toBe(true);
  for (const branch of ["t3/fix-html-image-details", "t3/fix-html-…mage-details"]) {
    const candidates = extractTerminalLinks(branch);
    expect(candidates.length).toBeGreaterThan(0);
    for (const candidate of candidates) {
      expect(canActivate(candidate.text)).toBe(false);
      await hover(candidate.text);
      expect(canActivate(candidate.text)).toBe(false);
      expect(await validate(candidate.text)).toBe(false);
    }
  }
  const pressedValidation = validate("src/main.ts:12:7");
  await hover("src/main.ts:12:7");
  expect(canActivate("src/main.ts:12:7")).toBe(false);
  await act(async () => {
    appAtomRegistry.set(pending, AsyncResult.success({ kind: "file" }));
  });
  expect(canActivate("src/main.ts:12:7")).toBe(true);
  expect(await pressedValidation).toBe(true);
  expect(canActivate("missing/file.ts")).toBe(false);
  await hover("missing/file.ts");
  expect(canActivate("missing/file.ts")).toBe(false);
  for (const path of ["/repo/src/…notes.ts", "/repo/src"]) {
    await hover(path);
    expect(canActivate(path)).toBe(true);
  }
  const grepHit = Atom.make<AsyncResult.AsyncResult<FilesystemEntryMetadata | null>>(
    AsyncResult.initial(),
  );
  fixture.metadata.set(key("/repo/src/a.js:1:function"), grepHit);
  fixture.metadata.set(
    key("/repo/src/a.js"),
    Atom.make<AsyncResult.AsyncResult<FilesystemEntryMetadata | null>>(
      AsyncResult.success<FilesystemEntryMetadata | null>({ kind: "file" }),
    ),
  );
  await hover("./src/a.js:1:function", "./src/a.js:1");
  expect(canActivate("./src/a.js:1")).toBe(false);
  await act(async () => {
    appAtomRegistry.set(grepHit, AsyncResult.success(null));
  });
  expect(canActivate("./src/a.js:1:function")).toBe(false);
  expect(canActivate("./src/a.js:1")).toBe(true);
  fixture.metadata.set(
    key("/repo/src:1:22:DD"),
    Atom.make<AsyncResult.AsyncResult<FilesystemEntryMetadata | null>>(
      AsyncResult.success<FilesystemEntryMetadata | null>({ kind: "directory" }),
    ),
  );
  await hover("/repo/src:1:22:DD", "/repo/src:1:22");
  expect(canActivate("/repo/src:1:22:DD")).toBe(true);
  expect(canActivate("/repo/src:1:22")).toBe(false);
  await hover(null);
  expect(canActivate("/repo/src")).toBe(false);
  fixture.metadata.set(
    key("/home/alice/notes.ts"),
    Atom.make<AsyncResult.AsyncResult<FilesystemEntryMetadata | null>>(
      AsyncResult.success<FilesystemEntryMetadata | null>({ kind: "file" }),
    ),
  );
  await screen.rerender(
    <AppAtomRegistryProvider>
      <Drawer threadRef={threadRef} cwd="/home/alice/project" onCloseTerminal={() => {}} />
    </AppAtomRegistryProvider>,
  );
  await act(async () => {
    fixture.pendingSurfaces.shift()?.();
  });
  expect(await validate("~/notes.ts:5:2")).toBe(true);
  await hover("~/notes.ts:5:2");
  expect(canActivate("~/notes.ts:5:2")).toBe(true);
});

it("stops a split paste on its original process once that process is replaced", async () => {
  const { other: threadRef } = setup();
  fixture.runWrite = async () =>
    fixture.writes.length >= 2 && fixture.writes.at(-1)?.expectedPid !== undefined
      ? AsyncResult.failure(Cause.fail(new TerminalProcessChangedError()))
      : { _tag: "Success" };
  await using _screen = await render(<Drawer threadRef={threadRef} onCloseTerminal={() => {}} />);
  await act(async () => {
    fixture.pendingSurfaces.shift()?.();
  });
  const paste = `\x1b[200~${"p".repeat(140_000)}\x1b[201~`;
  await act(async () => {
    fixture.typeIntoSurface?.(paste);
    fixture.typeIntoSurface?.("after");
  });
  expect(fixture.writes.map(({ data, expectedPid }) => ({ data, expectedPid }))).toEqual([
    { data: paste.slice(0, 65_536), expectedPid: 123 },
    { data: paste.slice(65_536, 131_072), expectedPid: 123 },
    { data: "\x1b[201~", expectedPid: 123 },
    { data: "after", expectedPid: undefined },
  ]);
});
it("keeps writable terminals attached while hidden so terminal replies and chunked pastes continue", async () => {
  const { other: threadRef } = setup();
  fixture.setSession(threadRef, "closed", 0);
  let settleHeld = () => {};
  fixture.runWrite = (input) => {
    if (input?.plainWrite === "start") {
      return new Promise((resolve) => {
        settleHeld = () => {
          fixture.runWrite = () => Promise.resolve({ _tag: "Success" });
          resolve({ _tag: "Success" });
        };
      });
    }
    return Promise.resolve({ _tag: "Success" });
  };
  await using screen = await render(
    <Drawer threadRef={threadRef} visible onCloseTerminal={() => {}} />,
  );
  await act(async () => {
    fixture.pendingSurfaces.shift()?.();
  });
  await act(async () => {
    fixture.sessionEvent(threadRef, "snapshot", 123, {
      history: "initial\r\n",
      sessionGeneration: "gen-1",
      sequence: 1,
    });
  });
  expect(fixture.resets).toEqual(["initial\r\n"]);
  expect(fixture.surfaceOptions).toHaveLength(1);

  // Start a split paste, then hide the drawer before remaining chunks flush.
  const largePaste = "p".repeat(70_000);
  fixture.typeIntoSurface?.(largePaste);
  await screen.rerender(
    <Drawer threadRef={threadRef} visible={false} onCloseTerminal={() => {}} />,
  );
  expect(fixture.surfaceOptions).toHaveLength(1);
  fixture.messages.length = 0;
  fixture.resets.length = 0;

  // Live output (such as ESC[6n] cursor queries) continues flowing and terminal replies + queued paste chunks dispatch while hidden.
  await act(async () => {
    fixture.sessionEvent(threadRef, "output", 123, { data: "\x1b[6n", sequence: 2 });
  });
  expect(fixture.messages).toEqual(["\x1b[6n"]);
  expect(fixture.resets).toEqual([]);

  fixture.surfaceOptions.at(-1)!.onReply("\x1b[12;34R");
  await act(async () => {
    settleHeld();
  });
  expect(fixture.writes.map(({ data, expectedPid }) => ({ data, expectedPid }))).toEqual([
    { data: largePaste.slice(0, 65_536), expectedPid: 123 },
    { data: largePaste.slice(65_536), expectedPid: 123 },
    { data: "\x1b[12;34R", expectedPid: undefined },
  ]);
  expect(fixture.writeFramings).toEqual([{ plainWrite: "start" }, { plainWrite: "end" }, {}]);
  expect(fixture.messages).toEqual(["\x1b[6n"]);

  // Showing again keeps the same surface and incremental snapshots still append without resetting Ghostty.
  await screen.rerender(<Drawer threadRef={threadRef} visible onCloseTerminal={() => {}} />);
  await act(async () => {
    fixture.sessionEvent(threadRef, "snapshot", 123, {
      history: "incremental-delta\r\n",
      incremental: true,
      sessionGeneration: "gen-1",
      sequence: 3,
    });
  });
  expect(fixture.surfaceOptions).toHaveLength(1);
  expect(fixture.resets).toEqual([]);
  expect(fixture.messages).toEqual(["\x1b[6n", "incremental-delta\r\n"]);
});

it.each([false, true])(
  "offers this window's size only to someone who can type (read only: %s)",
  async (readOnly) => {
    const { other: threadRef } = setup();
    fixture.readOnly = readOnly;
    const resizes: unknown[] = [];
    const toasts = vi.spyOn(toastManager, "add");
    fixture.runResize = async (args) => {
      resizes.push(args);
      return AsyncResult.success(undefined);
    };
    await using screen = await render(
      <Drawer threadRef={threadRef} visible onCloseTerminal={() => {}} />,
    );
    await act(async () => fixture.pendingSurfaces.shift()?.());
    const button = screen.getByRole("button", { name: "Use my size" });
    await expect.element(button).not.toBeInTheDocument();
    await act(async () => fixture.surfaceOptions.at(-1)!.onSharedSizeChange!(true));
    if (readOnly) {
      await expect.element(button).not.toBeInTheDocument();
      return;
    }
    await button.click();
    expect(resizes.at(-1)).toEqual({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        terminalId: "term-1",
        cols: 90,
        rows: 24,
        takeOver: true,
      },
    });
    await act(async () => {
      fixture.sessionEvent(threadRef, "snapshot", 123, { cols: 45, rows: 20 });
    });
    await vi.waitFor(
      () =>
        expect(toasts).toHaveBeenCalledWith(
          expect.objectContaining({ title: "Another device limits the size of this terminal." }),
        ),
      2_000,
    );
  },
);

it("keeps shared grid and avoids duplicate errors while awaiting incremental re-attach", async () => {
  const { other: threadRef } = setup();
  fixture.setSession(threadRef, "closed", 0);
  await using _screen = await render(
    <Drawer threadRef={threadRef} visible onCloseTerminal={() => {}} />,
  );
  await act(async () => {
    fixture.pendingSurfaces.shift()?.();
  });
  await act(async () => {
    fixture.sessionEvent(threadRef, "snapshot", 123, {
      history: "initial\r\n",
      sessionGeneration: "gen-1",
      sequence: 1,
      cols: 120,
      rows: 40,
      error: "Previous shell warning",
    });
  });
  expect(fixture.sharedGrids.at(-1)).toEqual({ cols: 120, rows: 40 });
  expect(fixture.messages.some((line) => line.includes("Previous shell warning"))).toBe(true);

  fixture.sharedGrids.length = 0;
  fixture.messages.length = 0;
  fixture.resets.length = 0;

  // Pending incremental attach exposes version: 0 / grid: null / error: null and must not clear the shared grid or duplicate errors.
  await act(async () => {
    fixture.setPendingSession(threadRef);
  });
  await act(async () => {
    fixture.setPendingSession(threadRef);
  });
  expect(fixture.sharedGrids).toEqual([]);

  await act(async () => {
    fixture.sessionEvent(threadRef, "snapshot", 123, {
      history: "delta\r\n",
      incremental: true,
      sessionGeneration: "gen-1",
      sequence: 2,
      cols: 120,
      rows: 40,
      error: "Previous shell warning",
    });
  });
  expect(fixture.sharedGrids).toEqual([{ cols: 120, rows: 40 }]);
  expect(fixture.resets).toEqual([]);
  expect(fixture.messages).toEqual(["delta\r\n"]);

  // A real version: 0 attach failure must still surface its error message.
  await act(async () => {
    fixture.setSession(threadRef, "error", 0, undefined, "Attach failed");
  });
  expect(fixture.messages.some((line) => line.includes("Attach failed"))).toBe(true);
});

it("cancels a queued split paste with Ctrl+C without printing a superseded chunk error", async () => {
  const control = "\x03";
  const { other: threadRef } = setup();
  let failFirstChunk = () => {};
  fixture.runWrite = (input) => {
    if (input?.plainWrite === "start") {
      return new Promise((resolve) => {
        failFirstChunk = () =>
          resolve(
            AsyncResult.failure(Cause.die(new Error("Input cancelled before the shell was ready"))),
          );
      });
    }
    return Promise.resolve({ _tag: "Success" });
  };
  await using _screen = await render(
    <Drawer threadRef={threadRef} visible onCloseTerminal={() => {}} />,
  );
  await act(async () => {
    fixture.pendingSurfaces.shift()?.();
  });
  await act(async () => {
    fixture.sessionEvent(threadRef, "snapshot", 123, {
      sessionGeneration: "gen-1",
      sequence: 1,
    });
  });

  const large = "p".repeat(140_000);
  fixture.typeIntoSurface?.(large);
  fixture.typeIntoSurface?.("\r");
  await act(async () => {
    fixture.typeIntoSurface?.(control);
  });
  expect(fixture.writes.map(({ data }) => data)).toEqual([large.slice(0, 65_536), control]);

  await act(async () => {
    failFirstChunk();
  });
  await act(async () => {
    fixture.typeIntoSurface?.("next");
  });

  expect(fixture.writes.map(({ data, expectedPid }) => ({ data, expectedPid }))).toEqual([
    { data: large.slice(0, 65_536), expectedPid: 123 },
    { data: control, expectedPid: undefined },
    { data: "", expectedPid: 123 },
    { data: "next", expectedPid: undefined },
  ]);
  expect(fixture.writeFramings).toEqual([{ plainWrite: "start" }, {}, { plainWrite: "abort" }, {}]);
  expect(fixture.messages).toEqual([]);
});

it("drops stale queued chunks on session reattach and terminal remount without stale errors and accepts fresh interrupts", async () => {
  const { other: threadRef } = setup();
  let failHeld = () => {};
  let settleHeld = () => {};
  const holdFirstWrite = () => {
    fixture.runWrite = () =>
      new Promise((resolve) => {
        failHeld = () => {
          fixture.runWrite = () => Promise.resolve({ _tag: "Success" });
          resolve(AsyncResult.failure(Cause.die(new Error("stale session write error"))));
        };
        settleHeld = () => {
          fixture.runWrite = () => Promise.resolve({ _tag: "Success" });
          resolve({ _tag: "Success" });
        };
      });
  };
  await using screen = await render(
    <Drawer threadRef={threadRef} visible onCloseTerminal={() => {}} />,
  );
  await act(async () => {
    fixture.pendingSurfaces.shift()?.();
  });
  await act(async () => {
    fixture.sessionEvent(threadRef, "snapshot", 123, {
      sessionGeneration: "gen-1",
      sequence: 1,
    });
  });

  // Part 1: session generation / lifecycleVersion reattach while a write and queued paste are pending.
  holdFirstWrite();
  fixture.typeIntoSurface?.("old-input");
  fixture.typeIntoSurface?.("p".repeat(70_000));
  fixture.typeIntoSurface?.("stale-key");
  await act(async () => {
    fixture.sessionEvent(threadRef, "snapshot", 456, {
      history: "reattached\r\n",
      sessionGeneration: "gen-2",
      sequence: 1,
    });
    failHeld();
  });
  expect(fixture.writes.map(({ data }) => data)).toEqual(["old-input"]);
  expect(fixture.messages).toEqual([]);

  await act(async () => {
    fixture.typeIntoSurface?.("fresh");
    fixture.typeIntoSurface?.("\x03");
    fixture.typeIntoSurface?.("\x04");
  });
  expect(fixture.writes.map(({ data }) => data)).toEqual(["old-input", "fresh", "\x03", "\x04"]);
  expect(fixture.messages).toEqual([]);

  // Part 2: terminal instance remount (new surface identity) during an in-flight paste, then fresh input.
  fixture.writes.length = 0;
  fixture.writeFramings.length = 0;
  const large = "r".repeat(70_000);
  holdFirstWrite();
  fixture.typeIntoSurface?.(large);
  fixture.typeIntoSurface?.("stale-remount");
  await screen.rerender(
    <Drawer threadRef={threadRef} cwd="/repo-reattached" visible onCloseTerminal={() => {}} />,
  );
  await act(async () => {
    fixture.pendingSurfaces.shift()?.();
  });
  await act(async () => {
    settleHeld();
  });
  expect(fixture.writes.map(({ data, expectedPid }) => ({ data, expectedPid }))).toEqual([
    { data: large.slice(0, 65_536), expectedPid: 456 },
    { data: "", expectedPid: 456 },
  ]);
  expect(fixture.writeFramings).toEqual([{ plainWrite: "start" }, { plainWrite: "abort" }]);
  expect(fixture.messages).toEqual([]);

  await act(async () => {
    fixture.typeIntoSurface?.("after-remount");
  });
  expect(fixture.writes.slice(2).map(({ data, expectedPid }) => ({ data, expectedPid }))).toEqual([
    { data: "after-remount", expectedPid: undefined },
  ]);
  expect(fixture.messages).toEqual([]);
});

it("renames a terminal in the list, and leaves the name alone on Escape", async () => {
  const { other: threadRef } = setup("running");
  const onRenameTerminal = vi.fn();
  await using screen = await render(
    <Drawer
      threadRef={threadRef}
      terminalIds={["term-1", "term-2"]}
      onCloseTerminal={() => {}}
      onRenameTerminal={onRenameTerminal}
    />,
  );
  const tab = screen.getByRole("button", { name: "Terminal 2", exact: true });
  const name = screen.getByRole("textbox", { name: "Terminal name" });

  await tab.dblClick();
  await userEvent.fill(name, "Logs");
  await userEvent.keyboard("{Escape}");
  await tab.dblClick();
  await userEvent.fill(name, "Build");
  await userEvent.keyboard("{Enter}");
  await expect.element(tab).toBeVisible();
  expect(onRenameTerminal.mock.calls).toEqual([["term-2", "Build"]]);
});

it.each(["success", "failed", "cancelled", "restarted"] as const)(
  "handles a remote file batch when %s",
  async (outcome) => {
    const { other: threadRef } = setup("running");
    const onParentDrop = vi.fn();
    let finishUpload!: (path: string) => void;
    let failUpload!: (error: Error) => void;
    const waiting = new Promise<string>((resolve, reject) => {
      finishUpload = resolve;
      failUpload = reject;
    });
    fixture.upload = vi.fn(async ({ entry, signal, onProgress }) => {
      if (entry.file.name !== "two.txt") return `/host/${entry.file.name}`;
      onProgress(0.5);
      signal.addEventListener("abort", () => failUpload(new Error("Cancelled")), { once: true });
      return waiting;
    });
    await using screen = await render(
      <div onDrop={onParentDrop}>
        <Drawer threadRef={threadRef} onCloseTerminal={() => {}} />
      </div>,
    );
    await act(async () => {
      fixture.pendingSurfaces.shift()?.();
    });
    const dataTransfer = new DataTransfer();
    for (const name of ["one.txt", "two.txt", "three notes.txt"]) {
      dataTransfer.items.add(new File(["x"], name));
    }
    await act(async () => {
      fixture.surfaceMounts
        .at(-1)!
        .dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
    });
    await expect.element(screen.getByText("two.txt", { exact: true })).toBeVisible();
    expect(onParentDrop).not.toHaveBeenCalled();
    expect(fixture.writes).toEqual([]);
    if (outcome === "cancelled") {
      await screen.getByRole("button", { name: "Cancel", exact: true }).click();
    } else {
      await act(async () => {
        if (outcome === "restarted") fixture.sessionEvent(threadRef, "restarted", 456);
        if (outcome === "failed") failUpload(new Error("Transfer failed"));
        else finishUpload("/host/two.txt");
      });
    }
    if (outcome === "failed") {
      await expect.element(screen.getByText(/Could not attach two.txt/)).toBeVisible();
    } else if (outcome === "restarted") {
      await expect.element(screen.getByRole("button", { name: "Copy path" })).toBeVisible();
    }
    expect(fixture.writes).toEqual(
      outcome === "success"
        ? [
            {
              threadId: threadRef.threadId,
              data: "/host/one.txt /host/two.txt '/host/three notes.txt' ",
              expectedPid: 123,
            },
          ]
        : [],
    );
    expect(fixture.upload).toHaveBeenCalledTimes(
      outcome === "failed" || outcome === "cancelled" ? 2 : 3,
    );
  },
);

it("uses an existing local file without uploading it", async () => {
  const { other: threadRef } = setup("running");
  fixture.dropTarget = "local";
  using _bridge = stubGlobal("desktopBridge", {
    getPathForFile: (file: File) => `/tmp/${file.name}`,
  });
  await using _screen = await render(<Drawer threadRef={threadRef} onCloseTerminal={() => {}} />);
  await act(async () => {
    fixture.pendingSurfaces.shift()?.();
  });
  await act(async () => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(["x"], "my notes.txt"));
    fixture.surfaceMounts
      .at(-1)!
      .dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
  });
  expect(fixture.writes).toContainEqual({
    threadId: threadRef.threadId,
    data: "'/tmp/my notes.txt' ",
    expectedPid: 123,
  });
});

it("clears the history on Cmd+K, and only redraws a full-screen program", async () => {
  const { other: threadRef } = setup("running");
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  await using _screen = await render(<Drawer threadRef={threadRef} onCloseTerminal={() => {}} />);
  await act(async () => {
    fixture.pendingSurfaces.shift()?.();
  });
  const pressClear = () =>
    act(async () => {
      fixture.pressKey!(new KeyboardEvent("keydown", { key: "k", metaKey: true }));
    });
  const sent = () => fixture.writes.splice(0).map(({ data }) => data);

  sent();
  await pressClear();
  expect(sent()).toEqual(["CLEAR", "\f"]);
  fixture.alternateScreen = true;
  await pressClear();
  fixture.alternateScreen = false;
  expect(sent()).toEqual(["\f"]);
});

const SPLIT = {
  layout: { direction: "horizontal", ratio: 0.5, first: "term-1", second: "term-2" },
} as const;

it.each(["drawer", "panel"] as const)(
  "keeps a dragged divider across zoom and tab changes in the %s",
  async (mode) => {
    await import("~/index.css");
    await page.viewport(1100, 780);
    const { other: threadRef } = setup("running");
    const onPaneLayoutChange = vi.fn();
    let layout: PaneLayout = { root: SPLIT.layout, zoomed: false };
    const drawer = () => (
      <div className={mode === "panel" ? "flex h-60" : undefined}>
        <Drawer
          mode={mode}
          threadRef={threadRef}
          onCloseTerminal={() => {}}
          terminalIds={["term-1", "term-2"]}
          terminalGroup={{ layout: layout.root, ...(layout.zoomed ? { zoomed: true } : {}) }}
          onPaneLayoutChange={(_group, next) => {
            layout = next;
            onPaneLayoutChange(next);
          }}
        />
      </div>
    );
    await using screen = await render(drawer());
    const divider = () =>
      screen.getByRole("separator", { name: "Resize pane width" }).element() as HTMLElement;
    const pane = (id = "term-1") => document.querySelector<HTMLElement>(`[data-pane="${id}"]`)!;
    const width = () => pane().getBoundingClientRect().width;
    const total = width() * 2;
    const showsWidth = (expected: number) =>
      vi.waitFor(() => expect(width()).toBeCloseTo(expected, 0));
    const press = () => {
      const box = divider().getBoundingClientRect();
      const send = (
        type: "mousePressed" | "mouseMoved" | "mouseReleased",
        by: number,
        buttons: number,
      ) =>
        cdp().send("Input.dispatchMouseEvent", {
          type,
          x: box.x + box.width / 2 + by,
          y: box.y + box.height / 2,
          button: "left",
          buttons,
        });
      return {
        down: () => send("mousePressed", 0, 1),
        move: (by: number) => send("mouseMoved", by, 1),
        up: (by: number) => send("mouseReleased", by, 0),
      };
    };
    const shell = pane().querySelector<HTMLElement>('[tabindex="-1"]')!;
    shell.focus();

    let drag = press();
    await drag.down();
    await drag.move(20);
    await drag.move(60);
    await showsWidth(total / 2 + 60);
    expect(onPaneLayoutChange).not.toHaveBeenCalled();
    await drag.up(60);
    expect(onPaneLayoutChange).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(shell);

    layout = { ...layout, zoomed: true };
    await screen.rerender(drawer());
    await showsWidth(total);
    layout = { ...layout, zoomed: false };
    await screen.rerender(drawer());
    await showsWidth(total / 2 + 60);
    await screen.rerender(<div />);
    await screen.rerender(drawer());
    await showsWidth(total / 2 + 60);

    // The release can be lost: the pointer comes back with no button, or a key is next.
    drag = press();
    await drag.down();
    await drag.move(-40);
    await cdp().send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 5, buttons: 0 });
    await vi.waitFor(() => expect(onPaneLayoutChange).toHaveBeenCalledTimes(2));
    await screen.rerender(drawer());
    await showsWidth(total / 2 + 20);
    await drag.up(-40);
    await page.elementLocator(pane("term-2")).click();
    expect(pane("term-2").contains(document.activeElement)).toBe(true);
    drag = press();
    await drag.down();
    await drag.move(-20);
    await userEvent.keyboard("a");
    expect(onPaneLayoutChange).toHaveBeenCalledTimes(3);
    await screen.rerender(drawer());
    await showsWidth(total / 2);
    await drag.up(-20);
    drag = press();
    await drag.down();
    await drag.move(-50);
    await showsWidth(total / 2 - 50);
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(width()).toBeCloseTo(total / 2, 0));
    await drag.up(-50);
    expect(onPaneLayoutChange).toHaveBeenCalledTimes(3);
  },
);

it("fills the tab with one pane and keeps the others running behind it", async () => {
  const { other: threadRef } = setup("running");
  const drawer = (zoomed: boolean) => (
    <Drawer
      threadRef={threadRef}
      onCloseTerminal={() => {}}
      terminalIds={["term-1", "term-2"]}
      terminalGroup={{ ...SPLIT, ...(zoomed ? { zoomed: true as const } : {}) }}
    />
  );
  await using screen = await render(drawer(false));
  const pane = (id: string) => document.querySelector<HTMLElement>(`[data-pane="${id}"]`)!;
  const [first, second] = [pane("term-1"), pane("term-2")];
  const { width } = first.getBoundingClientRect();
  await screen.rerender(drawer(true));
  expect(first.getBoundingClientRect().width).toBeCloseTo(width * 2, 0);
  expect(pane("term-2")).toBe(second);
  expect(second.inert).toBe(true);
  expect(second.getBoundingClientRect().width).toBeCloseTo(width, 0);
});

it("renames the only terminal", async () => {
  const { other: threadRef } = setup("running");
  const onRenameTerminal = vi.fn();
  await using screen = await render(
    <Drawer threadRef={threadRef} onCloseTerminal={() => {}} onRenameTerminal={onRenameTerminal} />,
  );
  await act(async () => startTerminalRename(threadRef, "term-1"));
  const field = screen.getByRole("textbox", { name: "Terminal name" });
  await field.fill("server");
  await userEvent.keyboard("{Enter}");
  expect(onRenameTerminal.mock.calls).toEqual([["term-1", "server"]]);
  expect(document.querySelector('input[aria-label="Terminal name"]')).toBeNull();
});

it("shows the drawer actions when the terminal receives keyboard focus", async () => {
  await import("~/index.css");
  const { other: threadRef } = setup();
  await using screen = await render(<Drawer threadRef={threadRef} onCloseTerminal={() => {}} />);
  const toolbar = screen.container.querySelector<HTMLElement>("[data-floating-terminal-toolbar]")!;
  expect(getComputedStyle(toolbar).opacity).toBe("0");
  const split = screen.getByRole("button", { name: /^Split Terminal/ }).element() as HTMLElement;
  split.focus();
  await expect.poll(() => getComputedStyle(toolbar).opacity).toBe("1");
  split.blur();
  await expect.poll(() => getComputedStyle(toolbar).opacity).toBe("0");
});

function dragTerminalWithMouse(element: Element) {
  const mouse = cdp();
  return {
    start: async () => {
      const box = element.getBoundingClientRect();
      await mouse.send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: box.x + 3,
        y: box.y + box.height / 2,
        button: "left",
        buttons: 1,
      });
    },
    point: (type: "mouseMoved" | "mouseReleased", x: number, y: number) =>
      mouse.send("Input.dispatchMouseEvent", {
        type,
        button: type === "mouseReleased" ? "left" : "none",
        buttons: type === "mouseReleased" ? 0 : 1,
        x,
        y,
      }),
  };
}

it("drops a named terminal on the center of another pane and cancels on Escape", async () => {
  await import("~/index.css");
  const { other: threadRef } = setup("running");
  const onPaneLayoutChange = vi.fn();
  const onMovePaneToTab = vi.fn();
  const drawer = (layout: PaneLayout["root"] = SPLIT.layout) => (
    <Drawer
      threadRef={threadRef}
      onCloseTerminal={() => {}}
      terminalIds={["term-1", "term-2"]}
      terminalGroup={{ layout }}
      onPaneLayoutChange={onPaneLayoutChange}
      onMovePaneToTab={onMovePaneToTab}
    />
  );
  await using screen = await render(drawer());
  await act(async () => {
    for (const ready of fixture.pendingSurfaces.splice(0)) ready();
    fixture.sessionEvent(threadRef, "snapshot", 123, { sequence: 1, sessionGeneration: "drag" });
  });
  const name = screen.getByRole("button", { name: "Terminal 1", exact: true }).element();
  const pane = document.querySelector('[data-pane="term-2"]')!;
  const { x, y, width, height } = pane.getBoundingClientRect();
  const destination = { clientX: x + width / 2, clientY: y + height / 2 };
  expect(
    document.elementFromPoint(destination.clientX, destination.clientY)?.closest("[data-pane]"),
  ).toBe(pane);
  const mouse = dragTerminalWithMouse(name);
  const point = (type: "mouseMoved" | "mouseReleased") =>
    mouse.point(type, destination.clientX, destination.clientY);
  await mouse.start();
  await point("mouseMoved");
  await vi.waitFor(() => expect(document.querySelector("[data-pane-drop-preview]")).not.toBeNull());
  expect(onPaneLayoutChange).not.toHaveBeenCalled();
  await act(async () => {
    fixture.sessionEvent(threadRef, "output", 123, { sequence: 2, data: "still running\r\n" });
  });
  expect(fixture.messages).toContain("still running\r\n");
  await userEvent.keyboard("{Escape}");
  await point("mouseReleased");
  expect(onPaneLayoutChange).not.toHaveBeenCalled();
  await mouse.start();
  await point("mouseMoved");
  await point("mouseReleased");
  const swapped = { ...SPLIT.layout, first: "term-2", second: "term-1" };
  expect(onPaneLayoutChange).toHaveBeenCalledExactlyOnceWith("group-1", {
    root: swapped,
    zoomed: false,
  });
  await screen.rerender(drawer(swapped));
  expect(document.querySelector('[data-pane="term-2"]')).toBe(pane);
  expect(fixture.surfaceOptions).toHaveLength(2);

  const bar = document.querySelector("[data-terminal-tab-drop]")!.getBoundingClientRect();
  await mouse.start();
  await mouse.point("mouseMoved", bar.right - 8, bar.bottom - 8);
  await mouse.point("mouseReleased", bar.right - 8, bar.bottom - 8);
  expect(onMovePaneToTab).toHaveBeenCalledExactlyOnceWith("group-1", "term-1");
});

it("marks an outside drop on a full drawer tab as blocked but still allows a swap", async () => {
  await import("~/index.css");
  const { other: threadRef } = setup("running");
  const onDropPaneBetweenGroups = vi.fn();
  const ids = ["term-1", "term-2", "term-3", "term-4", "term-5"];
  await using screen = await render(
    <Drawer
      threadRef={threadRef}
      terminalIds={ids}
      terminalGroups={[
        { id: "group-1", terminalIds: ids.slice(0, 4) },
        { id: "group-2", terminalIds: ids.slice(4) },
      ]}
      onCloseTerminal={() => {}}
      onDropPaneBetweenGroups={onDropPaneBetweenGroups}
    />,
  );
  const list = screen.getByRole("button", { name: "5 terminals" });
  const openList = async () => {
    await list.click();
    await expect
      .element(page.getByRole("button", { name: "Terminal 5", exact: true }))
      .toBeVisible();
    return page.getByRole("button", { name: "Terminal 5", exact: true }).element();
  };
  const box = document.querySelector('[data-pane="term-1"]')!.getBoundingClientRect();
  let mouse = dragTerminalWithMouse(await openList());
  await mouse.start();
  await mouse.point("mouseMoved", box.left + 10, box.top + box.height / 2);
  await vi.waitFor(() =>
    expect(
      document.querySelector("[data-pane-drop-preview]")?.classList.contains("border-destructive"),
    ).toBe(true),
  );
  await mouse.point("mouseReleased", box.left + 10, box.top + box.height / 2);
  expect(onDropPaneBetweenGroups).not.toHaveBeenCalled();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  mouse = dragTerminalWithMouse(await openList());
  await mouse.start();
  await mouse.point("mouseMoved", box.left + box.width / 2, box.top + box.height / 2);
  await mouse.point("mouseReleased", box.left + box.width / 2, box.top + box.height / 2);
  expect(onDropPaneBetweenGroups).toHaveBeenCalledExactlyOnceWith("term-5", "term-1", "swap");
});

it("keeps the terminal list closed until asked, pins it, and hides it for a full-size pane", async () => {
  await import("~/index.css");
  await page.viewport(1100, 780);
  localStorage.removeItem("t3code:terminal-list-pinned");
  const { other: threadRef } = setup("running");
  const onActiveTerminalChange = vi.fn();
  const onPaneLayoutChange = vi.fn();
  const drawer = (zoomed: boolean) => (
    <Drawer
      threadRef={threadRef}
      onCloseTerminal={() => {}}
      terminalIds={["term-1", "term-2", "term-3"]}
      terminalGroups={[
        {
          id: "group-1",
          terminalIds: ["term-1", "term-2"],
          layout: SPLIT.layout,
          ...(zoomed ? { zoomed: true as const } : {}),
        },
        { id: "group-2", terminalIds: ["term-3"] },
      ]}
      onActiveTerminalChange={onActiveTerminalChange}
      onPaneLayoutChange={onPaneLayoutChange}
    />
  );
  await using screen = await render(drawer(false));
  const width = () => document.querySelector('[data-pane="term-1"]')!.getBoundingClientRect().width;
  const button = screen.getByRole("button", { name: "3 terminals" });
  const third = page.getByRole("button", { name: "Terminal 3", exact: true });
  const full = width();
  expect(full * 2).toBeCloseTo(screen.container.getBoundingClientRect().width, 0);
  await expect.element(third).not.toBeInTheDocument();
  await button.click();
  await third.click();
  expect(onActiveTerminalChange).toHaveBeenLastCalledWith("term-3");
  await expect.element(third).not.toBeInTheDocument();

  await button.click();
  await page.getByRole("button", { name: "Pin the terminal list" }).click();
  await expect.element(third).toBeVisible();
  expect(width()).toBeLessThan(full);
  await screen.rerender(drawer(true));
  await expect.element(third).not.toBeInTheDocument();
  await screen.rerender(drawer(false));
  await expect.element(third).toBeVisible();
  await button.click();
  await expect.element(third).not.toBeInTheDocument();
  expect(width()).toBeCloseTo(full, 0);

  await screen.getByRole("button", { name: "Full-size pane on or off" }).first().click();
  expect(onPaneLayoutChange).toHaveBeenLastCalledWith("group-1", {
    root: SPLIT.layout,
    zoomed: true,
  });
});
