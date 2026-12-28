import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { expect, it, vi } from "vite-plus/test";
import { act, fakeTimers, render } from "../../test/render";
import { selectThreadRightPanelState, useRightPanelStore } from "../rightPanelStore";
import { useTerminalUiStateStore } from "../terminalUiStateStore";
import { useRightPanelSurfaceClose } from "./useRightPanelSurfaceClose";

const fixture = vi.hoisted(() => ({
  confirm: (_labels: readonly string[]): Promise<boolean> => Promise.resolve(false),
  allowed: new Set<string>(),
  sessions: new Map<string, string>(),
  failClose: false,
  runState: "unknown",
  previewSessions: {} as Record<string, unknown>,
  shells: new Map<string, unknown>(),
}));
const toasts = vi.hoisted((): Array<{ actionProps: { onClick: () => void } }> => []);
vi.mock("../components/ui/toast", () => ({
  stackedThreadToast: (toast: unknown) => toast,
  toastManager: {
    add: (toast: (typeof toasts)[number]) => String(toasts.push(toast)),
    close: () => {},
  },
}));
vi.mock("../lib/terminalCloseConfirm", () => ({
  confirmTerminalClose: (labels: readonly string[]) => fixture.confirm(labels),
}));
vi.mock("../components/ChatView.logic", () => ({
  agentControlledBrowserCloseConfirmation: () => null,
}));
vi.mock("../previewStateStore", () => ({
  readThreadPreviewState: () => ({ sessions: fixture.previewSessions, desktopByTabId: {} }),
  useThreadPreviewState: () => ({ sessions: fixture.previewSessions, desktopByTabId: {} }),
  setActivePreviewTab: () => {},
  beginPreviewSessionClose: () => {},
  cancelPreviewSessionClose: () => {},
}));
vi.mock("../browser/previewRuntime", () => ({ rendersServerTabNatively: () => false }));
vi.mock("../state/primaryEnvironment", async () => {
  const { Atom } = await import("effect/reactivity");
  return { primaryEnvironmentIdAtom: Atom.make(null) };
});
vi.mock("../state/session", () => ({
  useEnvironmentScope: (id: string) => fixture.allowed.has(id),
  readEnvironmentScope: (id: string) => fixture.allowed.has(id),
}));
vi.mock("../state/entities", () => ({
  useThreadWorkspace: () => null,
  useProject: () => null,
  readThreadShell: (ref: ScopedThreadRef) => fixture.shells.get(ref.threadId) ?? null,
  waitForThreadShellRemoval: async () => true,
}));
vi.mock("../state/terminalSessions", () => ({
  useKnownTerminalSessions: () => null,
  readTerminalRunState: () => fixture.runState,
  canCloseStopProgram: () => true,
}));
vi.mock("../composerDraftStore", async () => {
  const Schema = await import("effect/Schema");
  return {
    useComposerDraftStore: () => null,
    DraftId: Schema.String.pipe(Schema.brand("DraftId")),
  };
});
vi.mock("../state/use-atom-command", () => ({
  useAtomCommand:
    (_command: unknown, label: string) =>
    async (request: {
      environmentId: string;
      input: { threadId: string; terminalId: string; data?: string };
    }) => {
      const key = `${request.environmentId}/${request.input.threadId}/${request.input.terminalId}`;
      if (label === "terminal close" && fixture.failClose) return { _tag: "Failure" };
      if (label === "terminal close" || label === "terminal write") fixture.sessions.delete(key);
      return { _tag: "Success" };
    },
}));
// The commands are replaced above; importing their runtime would connect a client.
vi.mock("../state/terminal", () => ({ terminalEnvironment: { open: {}, close: {}, write: {} } }));
vi.mock("../state/preview", () => ({ previewEnvironment: { close: {} } }));
vi.mock("../state/threads", () => ({ threadEnvironment: { delete: {} } }));
vi.mock("../state/shell", () => ({ environmentShell: { stateValueAtom: () => null } }));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  isAtomCommandInterrupted: () => false,
}));

function setup(mode: "single" | "all") {
  fixture.allowed = new Set(["environment-a", "environment-b"]);
  fixture.sessions = new Map();
  fixture.failClose = false;
  fixture.runState = "unknown";
  useRightPanelStore.setState({ byThreadKey: {} });
  useTerminalUiStateStore.setState({ terminalUiStateByThreadKey: {} });
  const original: ScopedThreadRef = {
    environmentId: EnvironmentId.make("environment-a"),
    threadId: ThreadId.make("thread-a"),
  };
  const other: ScopedThreadRef = {
    environmentId: EnvironmentId.make("environment-b"),
    threadId: ThreadId.make("thread-b"),
  };
  for (const ref of [original, other]) {
    fixture.sessions.set(`${ref.environmentId}/${ref.threadId}/term-1`, "history to preserve");
    useRightPanelStore.getState().openTerminal(ref, "term-1");
  }
  const surface = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, original)
    .surfaces[0]!;
  let resolve!: (confirmed: boolean) => void;
  const confirmation = new Promise<boolean>((done) => {
    resolve = done;
  });
  fixture.confirm = () => confirmation;
  function Harness({ threadRef }: { threadRef: ScopedThreadRef }) {
    const { closeSurface, closeAllSurfaces } = useRightPanelSurfaceClose({
      threadRef,
      terminalLabelsById: new Map(),
    });
    return (
      <button onClick={() => (mode === "all" ? closeAllSurfaces() : closeSurface(surface))}>
        Close original terminal
      </button>
    );
  }
  return { original, other, Harness, resolve };
}

it.each([
  { mode: "single", failClose: false },
  { mode: "all", failClose: false },
] as const)(
  "keeps a pending $mode close on its original environment and thread, fallback=$failClose",
  async ({ mode, failClose }) => {
    const { original, other, Harness, resolve } = setup(mode);
    fixture.failClose = failClose;
    await using screen = await render(<Harness threadRef={original} />);
    await screen.getByRole("button").click();
    expect(fixture.sessions.size).toBe(2);
    await screen.rerender(<Harness threadRef={other} />);
    await act(async () => {
      resolve(true);
    });
    expect([...fixture.sessions]).toEqual([
      ["environment-b/thread-b/term-1", "history to preserve"],
    ]);
    const panels = useRightPanelStore.getState().byThreadKey;
    expect(selectThreadRightPanelState(panels, original).surfaces).toEqual([]);
    expect(selectThreadRightPanelState(panels, other).surfaces).toHaveLength(1);
  },
);

it.each([
  { mode: "single", outcome: "cancel" },
  { mode: "single", outcome: "revoked" },
  { mode: "all", outcome: "cancel" },
  { mode: "all", outcome: "revoked" },
] as const)(
  "leaves both sessions intact when $mode confirmation is $outcome",
  async ({ mode, outcome }) => {
    const { original, other, Harness, resolve } = setup(mode);
    await using screen = await render(<Harness threadRef={original} />);
    await screen.getByRole("button").click();
    expect(fixture.sessions.size).toBe(2);
    await screen.rerender(<Harness threadRef={other} />);
    if (outcome === "revoked") fixture.allowed.delete(original.environmentId);
    await act(async () => {
      resolve(outcome !== "cancel");
    });
    expect(fixture.sessions.size).toBe(2);
    expect(
      useRightPanelStore.getState().byThreadKey[scopedThreadKey(other)]?.surfaces,
    ).toHaveLength(1);
  },
);

const terminalSurfaces = (ref: ScopedThreadRef) =>
  selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref).surfaces.flatMap(
    (surface) => (surface.kind === "terminal" ? [surface.terminalIds] : []),
  );

async function closeLiveTerminals() {
  const fixtures = setup("all");
  const { original, Harness, resolve } = fixtures;
  fixture.runState = "idle";
  const store = useRightPanelStore.getState();
  store.openTerminal(original, "term-2");
  store.splitTerminal(original, "terminal:term-1", "term-3");
  const screen = await render(<Harness threadRef={original} />);
  await screen.getByRole("button").click();
  const timers = fakeTimers();
  toasts.length = 0;
  await act(async () => resolve(true));
  await vi.waitFor(() => expect(toasts).toHaveLength(1));
  return { original, screen, timers };
}

it("keeps closed terminals running until the undo offer ends", async () => {
  const { original, screen, timers } = await closeLiveTerminals();
  await using _screen = screen;
  using _timers = timers;
  const key = `${original.environmentId}/${original.threadId}/term-1`;
  expect(terminalSurfaces(original)).toEqual([]);
  expect(fixture.sessions.has(key)).toBe(true);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(fixture.sessions.has(key)).toBe(false);
});

it("puts closed terminals back in their tabs and splits on undo", async () => {
  const { original, screen, timers } = await closeLiveTerminals();
  await using _screen = screen;
  using _timers = timers;
  toasts[0]!.actionProps.onClick();
  expect(terminalSurfaces(original)).toEqual([["term-1", "term-3"], ["term-2"]]);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(fixture.sessions.has(`${original.environmentId}/${original.threadId}/term-1`)).toBe(true);
});
