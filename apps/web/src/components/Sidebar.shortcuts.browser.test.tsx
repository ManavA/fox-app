import {
  NodeId,
  ProviderSessionId,
  RuntimeRequestId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ThreadShell,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { ATTENTION_PANEL_MENU_ACTION, type DesktopBridge } from "@t3tools/contracts/ipc";
import { dispatchMenuAction } from "../shortcuts/dispatcher";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

// The thread route loads ChatView lazily; its first transform would eat the test's timeout.
import "~/components/ChatView";
import { settingsAfterSetup } from "~/onboarding/firstRun.logic";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import {
  dispatchedCommands,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  pushActivityLines,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../../test/fakeEnvironment";
import { openApp } from "../../test/openApp";

// The socket is the only fake layer.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const { compileResolvedKeybindingsConfig } = await import("@t3tools/shared/keybindings");
  const keybindings = compileResolvedKeybindingsConfig([
    { key: "mod+shift+]", command: "thread.next", when: "!previewFocus && !previewOpen" },
    { key: "mod+1", command: "thread.jump.1", when: "!previewFocus" },
    { key: "ctrl+e", command: "thread.next", when: "!terminalFocus" },
    { key: "ctrl+q", command: "thread.previous", when: "!terminalFocus" },
    { key: "mod+;", command: "agent.nextNeedsYou" },
    { key: "mod+shift+;", command: "agent.peekNextNeedsYou" },
  ]);
  return { ...actual, primaryServerKeybindingsAtom: Atom.make(keybindings) };
});

it("keeps custom thread shortcuts working after the composer takes focus", async () => {
  const first = threadWithHistory("thread-a", 1);
  const second = threadWithHistory("thread-b", 1);
  const third = threadWithHistory("thread-c", 1);
  const threads = [first, second, third];
  using _environment = installFakeEnvironment(threads);
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  await page.viewport(1400, 900);
  const path = (id: string) => `/${ENVIRONMENT_ID}/${id}`;
  await using app = await openApp(path(first.id));
  const composer = page.getByTestId("composer-editor");
  await userEvent.click(composer);
  await userEvent.keyboard("{Control>}e{/Control}");
  await vi.waitFor(() => expect(app.router.history.location.pathname).toBe(path(second.id)));
  await userEvent.click(composer);
  await userEvent.keyboard("{Control>}e{/Control}");
  await vi.waitFor(() => expect(app.router.history.location.pathname).toBe(path(third.id)));
  await userEvent.click(composer);
  await userEvent.keyboard("{Control>}q{/Control}");
  await vi.waitFor(() => expect(app.router.history.location.pathname).toBe(path(second.id)));

  const input = document.createElement("input");
  document.body.append(input);
  using _input = { [Symbol.dispose]: () => input.remove() };
  for (const attribute of ["data-keybinding-capture", "data-terminal-owner"]) {
    input.setAttribute(attribute, attribute === "data-terminal-owner" ? "drawer" : "");
    input.focus();
    await userEvent.keyboard("{Control>}e{/Control}");
    expect(app.router.history.location.pathname).toBe(path(second.id));
    input.removeAttribute(attribute);
  }

  // A focused widget that claims a thread jump (the SSH host suggestions) keeps it.
  input.addEventListener("keydown", (event) => event.stopPropagation());
  input.focus();
  await userEvent.keyboard("{Meta>}1{/Meta}");
  expect(app.router.history.location.pathname).toBe(path(second.id));
});

const at = (time: string) => DateTime.makeUnsafe(`2026-03-17T${time}:00.000Z`);
const agent = (
  name: string,
  shell: Partial<OrchestrationV2ThreadShell>,
  extra: Partial<FakeThread> = {},
): FakeThread => ({ ...threadWithHistory(name, 1), title: name, shell, ...extra });
const request = (
  kind: "command" | "user_input",
  summary: string,
  asked: string,
  commandDirectory?: string,
) => ({
  status: "waiting" as const,
  pendingRuntimeRequest: {
    id: RuntimeRequestId.make(`request-${asked}`),
    kind,
    createdAt: at(asked),
    summary,
    ...(commandDirectory ? { commandDirectory } : {}),
  },
});
const working = { status: "running" as const, activityRunStatus: "running" as const };

const parent = agent("Fix retry backoff", working);
const AGENTS = [
  agent("Checkout form", request("user_input", "Keep the coupon field?", "20:05")),
  agent("Move sessions", request("command", "pnpm db:migrate", "20:01")),
  parent,
  agent("Write failing test", working, { providerSubagentOf: parent.id }),
  agent("Search page", { latestRunCompletedAt: at("21:00") }),
  agent("Old question", {}),
];

const openAgents = (id: string) => {
  // Folded sections are kept there.
  localStorage.removeItem("t3code:sidebar:agent-sections-collapsed");
  return openApp(`/${ENVIRONMENT_ID}/${id}`, () =>
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
      sidebarAgentsByState: true,
    }),
  );
};
const rowsOf = () =>
  [...document.querySelectorAll("[data-testid^=sidebar-agents-], [data-testid=sidebar-row-agent]")]
    .map((row) => row.getAttribute("data-testid")!.replace("sidebar-agents-", "# "))
    .join();

it("lists agents by state, says what each one asks, and goes through them with one key", async () => {
  using _environment = installFakeEnvironment(AGENTS);
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
  await page.viewport(1400, 900);
  await using app = await openAgents("Old question");

  await expect.element(page.getByText("Wants to run pnpm db:migrate")).toBeVisible();
  await expect.element(page.getByText("Asks: Keep the coupon field?")).toBeVisible();
  const subagent = page.getByRole("button", { name: "Write failing test, Working" });
  await expect.element(subagent).not.toBeInTheDocument();
  const row = "sidebar-row-agent";
  // Idle is folded, but the open thread stays listed in it.
  expect(rowsOf()).toBe(
    ["# needs-you", row, row, "# done", row, "# working", row, "# idle", row].join(),
  );

  const path = () => decodeURIComponent(app.router.history.location.pathname);
  await userEvent.keyboard("{Control>};{/Control}");
  await expect.poll(path).toBe(`/${ENVIRONMENT_ID}/Move sessions`);
  await userEvent.keyboard("{Control>};{/Control}");
  await expect.poll(path).toBe(`/${ENVIRONMENT_ID}/Checkout form`);
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect.poll(path).toBe(`/${ENVIRONMENT_ID}/Move sessions`);

  // Only the open agent lists its subagents.
  await page.getByTestId(row).filter({ hasText: "Fix retry backoff" }).click();
  await expect.element(subagent).toBeVisible();
  await page.getByRole("button", { name: /^Working/ }).click();
  await expect.element(subagent).not.toBeInTheDocument();
});

it.each(["peek", "alert panel"] as const)(
  "answers an approval from %s and stays on page",
  async (surface) => {
    const asking = threadWithHistory("Rename the column", 1);
    const requestId = RuntimeRequestId.make("request-20:01");
    const sessionId = ProviderSessionId.make("session");
    const command = { text: "/bin/zsh -lc 'pnpm db:migrate'", cwd: "/work/project" };
    const approval: OrchestrationV2TurnItem = {
      id: TurnItemId.make("approval"),
      threadId: asking.id,
      runId: asking.runs[0]!.id,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 2,
      title: null,
      startedAt: at("20:01"),
      updatedAt: at("20:01"),
      completedAt: null,
      status: "waiting",
      type: "approval_request",
      requestId,
      requestKind: "command",
      prompt: `${command.text}\ncwd ${command.cwd}`,
      command,
    };
    using _environment = installFakeEnvironment(
      [
        agent("Old question", {}),
        {
          ...asking,
          title: "Rename the column",
          shell: request("command", "pnpm db:migrate", "20:01", "…/project"),
          runs: [{ ...asking.runs[0]!, status: "waiting", completedAt: null }],
          items: [...asking.items, approval],
          runtimeRequests: [
            {
              id: requestId,
              nodeId: NodeId.make("node-approval"),
              providerTurnId: null,
              nativeRequestRef: null,
              kind: "command",
              status: "pending",
              responseCapability: { type: "live", providerSessionId: sessionId },
              createdAt: at("20:01"),
              resolvedAt: null,
            },
          ],
        },
      ],
      { acceptCommands: true },
    );
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    await page.viewport(1400, 900);
    await using app = await openAgents("Old question");
    await expect.element(page.getByText("Wants to run pnpm db:migrate")).toBeVisible();
    await expect.element(page.getByText("…/project", { exact: true })).toBeVisible();

    if (surface === "alert panel") {
      const frame = document.createElement("iframe");
      document.body.append(frame);
      const previousBridge = window.desktopBridge;
      const restoreBridge = () => {
        if (previousBridge) window.desktopBridge = previousBridge;
        else delete window.desktopBridge;
      };
      const revealThreadPopout = vi.fn(async () => restoreBridge());
      const open = vi.spyOn(window, "open").mockReturnValue(frame.contentWindow);
      window.desktopBridge = {
        ...previousBridge,
        allowThreadPopout: async () => {},
        revealThreadPopout,
      } as unknown as DesktopBridge;
      try {
        dispatchMenuAction(ATTENTION_PANEL_MENU_ACTION);
        await vi.waitFor(() => expect(revealThreadPopout).toHaveBeenCalledOnce());
        const child = frame.contentDocument!;
        await vi.waitFor(() => {
          expect(child.querySelector("[data-attention-panel]")?.textContent).toContain(
            "pnpm db:migrate",
          );
          expect(child.querySelector("[data-attention-panel]")?.textContent).toContain("Needs you");
          expect(child.querySelector("[data-attention-panel]")?.textContent).toContain("…/project");
        });
        await vi.waitFor(() => {
          const approve = [...child.querySelectorAll("button")].find(
            (button) => button.textContent?.trim() === "Approve",
          );
          expect(approve).toBeDefined();
          approve?.click();
        });
        await expect
          .poll(() => dispatchedCommands().map((command) => command.type))
          .toContain("runtime-request.respond");
        expect(decodeURIComponent(app.router.history.location.pathname)).toBe(
          `/${ENVIRONMENT_ID}/Old question`,
        );
      } finally {
        open.mockRestore();
        frame.remove();
        restoreBridge();
      }
      return;
    }
    await userEvent.keyboard("{Control>}{Shift>};{/Shift}{/Control}");
    const peek = page.getByTestId("agent-peek");
    await peek.getByRole("button", { name: "Approve" }).click();
    await expect
      .poll(() => dispatchedCommands().map((command) => command.type))
      .toContain("runtime-request.respond");
    await userEvent.keyboard("{Escape}");
    await expect.element(peek).not.toBeInTheDocument();
    expect(decodeURIComponent(app.router.history.location.pathname)).toBe(
      `/${ENVIRONMENT_ID}/Old question`,
    );
  },
);

it("keeps working activity condensed in the list and full in the peek", async () => {
  const running = agent("Run the auth tests", {
    ...working,
    latestRunStartedAt: at("20:10"),
  });
  using _environment = installFakeEnvironment([agent("Old question", {}), running]);
  await page.viewport(1400, 900);
  await using _app = await openAgents("Old question");
  const row = page.getByTestId("sidebar-row-agent").filter({ hasText: "Run the auth tests" });
  await expect.element(row.getByTestId("agent-activity-line")).not.toBeInTheDocument();

  const line = (text: string, time: string) => ({
    threadId: running.id,
    kind: "output" as const,
    text,
    at: DateTime.formatIso(at(time)),
  });
  await expect.poll(() => pushActivityLines([line("from the turn before", "20:09")])).toBe(true);
  pushActivityLines([line("session.test.ts 41 passed", "20:11")]);
  await expect.element(row.getByText("Running command")).toBeVisible();
  await expect.element(row.getByText("session.test.ts 41 passed")).not.toBeInTheDocument();
  pushActivityLines([line("still the turn before", "20:09")]);
  await expect.element(row.getByTestId("agent-activity-line")).not.toBeInTheDocument();
  await row.hover();
  await row.getByRole("button", { name: /^Peek/ }).click();
  const peek = page.getByTestId("agent-peek");
  await expect.element(peek).toBeVisible();
  expect(pushActivityLines([line("session.test.ts 42 passed", "20:12")])).toBe(true);
  await expect.poll(() => peek.element().textContent).toContain("session.test.ts 42 passed");
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByTestId("agent-peek")).not.toBeInTheDocument();
});

it("switches between agents by state and project folders with one click", async () => {
  using _environment = installFakeEnvironment(AGENTS);
  await page.viewport(1400, 900);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/Old question`, () => {
    localStorage.removeItem("t3code:sidebar:agent-sections-collapsed");
    __setClientSettingsForTests(
      settingsAfterSetup(DEFAULT_CLIENT_SETTINGS, "2026-01-01T00:00:00.000Z"),
    );
  });
  const needsYou = page.getByTestId("sidebar-agents-needs-you");
  await expect.element(needsYou).toBeVisible();
  await page.getByRole("button", { name: "Show project folders" }).click();
  await expect.element(needsYou).not.toBeInTheDocument();
  await expect.element(page.getByTestId(/^sidebar-row-folder/).first()).toBeVisible();
  await page.getByRole("button", { name: "List agents by state" }).click();
  await expect.element(needsYou).toBeVisible();
});
