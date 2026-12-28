import { RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

// The thread route loads ChatView lazily; its first transform would eat the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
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
const request = (kind: "command" | "user_input", summary: string, asked: string) => ({
  status: "waiting" as const,
  pendingRuntimeRequest: {
    id: RuntimeRequestId.make(`request-${asked}`),
    kind,
    createdAt: at(asked),
    summary,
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

const openAgents = (id: string) =>
  openApp(`/${ENVIRONMENT_ID}/${id}`, () =>
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
      sidebarAgentsByState: true,
    }),
  );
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
  await expect
    .element(page.getByRole("button", { name: "Write failing test, Working" }))
    .toBeVisible();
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

  await page.getByRole("button", { name: /^Working/ }).click();
  await expect
    .element(page.getByRole("button", { name: "Write failing test, Working" }))
    .not.toBeInTheDocument();
});
