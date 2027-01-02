import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/components/ChatView";
import "@fontsource-variable/inter";
import "~/index.css";
import { openCommandPalette } from "~/commandPaletteBus";
import { getClientSettings } from "~/hooks/useSettings";
import { useRightPanelStore } from "~/rightPanelStore";
import {
  answerRpc,
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  dispatchedCommands,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  type FakeDriver,
  type FakeThread,
  threadWithHistory,
} from "../../../test/fakeEnvironment";
import { answerTaughtTasks, setTaughtTasks } from "../../../test/fakeTaughtTasks";
import { openApp } from "../../../test/openApp";
import { quietState } from "../taughtTasks/taskSamples.testkit";
import { clearAskPicks } from "./askPicksStore";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- The socket is the only fake layer.
vi.mock("../../../../../packages/client-runtime/src/connection/driver.ts", async (original) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    original<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const chat = (id: string, title: string, over: Partial<FakeThread> = {}): FakeThread => ({
  ...threadWithHistory(id, 2),
  title,
  ...over,
});
const running = (id: string, title: string): FakeThread => {
  const made = chat(id, title);
  const run = { ...made.runs.at(-1)!, status: "running" as const, completedAt: null };
  return {
    ...made,
    runs: [...made.runs.slice(0, -1), run],
    shell: { status: "running", activeRunId: run.id },
  };
};
const THREADS = [
  chat("open-chat", "Plan the north ridge map"),
  chat("invoices", "Totals off by a cent"),
  running("busy", "Move the trail photos"),
];
const environment = (
  threads: ReadonlyArray<FakeThread> = THREADS,
  more: Parameters<typeof installFakeEnvironment>[1] = {},
) => {
  clearAskPicks();
  return installFakeEnvironment(threads, {
    providers: [CODEX_PROVIDER, CLAUDE_PROVIDER],
    acceptCommands: true,
    plainWordSearch: true,
    chooseName: true,
    ...more,
  });
};
const rows = () => page.getByRole("option");
const first = () => rows().first();
const ask = async (words: string) => {
  openCommandPalette({});
  const field = page.getByRole("combobox");
  await expect.element(field).toBeVisible();
  await userEvent.fill(field, words);
};
const open = (width = 1280) =>
  page.viewport(width, 800).then(() => openApp(`/${ENVIRONMENT_ID}/open-chat`));

it("changes a setting in its row and stays open", async () => {
  using _environment = environment();
  await using _app = await open();
  await ask("sound off");
  await expect.element(first()).toMatchTextContent("Setting");
  await expect.element(first()).toMatchTextContent("Set to Quiet");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(getClientSettings().needsYouAlert).toBe("quiet"));
  await expect.element(page.getByRole("combobox")).toBeVisible();
});

it("opens a setting it is not sure about instead of changing it", async () => {
  using _environment = environment();
  await using app = await open();
  await ask("camera zoom flash thing");
  await expect.element(first()).toMatchTextContent("Capture flash");
  const before = getClientSettings();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(app.router.state.location.pathname).toContain("/settings"));
  expect(getClientSettings()).toEqual(before);
});

it("makes text larger with Enter and smaller with its button", async () => {
  using _environment = environment();
  await using _app = await open();
  await ask("make text bigger");
  await expect.element(first()).toMatchTextContent("16 px");
  await userEvent.keyboard("{Enter}");
  await expect.element(first()).toMatchTextContent("17 px");
  await first().getByRole("button", { name: "Smaller" }).click();
  await expect.element(first()).toMatchTextContent("16 px");
});

it("asks by name before it stops anything", async () => {
  using _environment = environment();
  await using _app = await open();
  await ask("stop everything");
  await expect.element(first()).toMatchTextContent("Stop everything");
  await userEvent.keyboard("{Enter}");
  const question = page.getByRole("alertdialog");
  await expect.element(question).toMatchTextContent("Move the trail photos");
  const stops = () => dispatchedCommands().filter(({ type }) => type === "thread.stop");
  expect(stops()).toEqual([]);
  await question.getByRole("button", { name: "Stop" }).click();
  await vi.waitFor(() => expect(stops()).toHaveLength(1));
});

it("opens code at its line, and keeps rows in place once the person moves", async () => {
  const code = Promise.withResolvers<void>();
  using _find = answerRpc(WS_METHODS.foxFind, () =>
    Effect.promise(() => code.promise).pipe(
      Effect.as({
        rows: [{ name: "retryPayment", path: "src/billing/retry.ts", line: 42, failed: false }],
      }),
    ),
  );
  using _environment = environment();
  await using _app = await open();
  await ask("where do we change the map");
  // The list follows the field one drawing later.
  await expect.element(rows().getByText("Totals off by a cent")).not.toBeInTheDocument();
  await expect.element(first()).toBeVisible();
  await userEvent.keyboard("{ArrowDown}");
  const before = rows()
    .elements()
    .map((row) => row.textContent);
  code.resolve();
  await userEvent.keyboard("{ArrowDown}{ArrowUp}");
  expect(
    rows()
      .elements()
      .map((row) => row.textContent),
  ).toEqual(before);

  await userEvent.fill(page.getByRole("combobox"), "where do we retry payments");
  await expect.element(first()).toMatchTextContent("src/billing/retry.ts:42");
  await expect.element(first()).toHaveAttribute("data-active");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(JSON.stringify(useRightPanelStore.getState())).toContain("src/billing/retry.ts"),
  );
});

it("finds a chat by a sentence", async () => {
  using _search = answerRpc(ORCHESTRATION_V2_WS_METHODS.searchThreads, (input: never) =>
    Effect.succeed({
      matches: (input as { plainWords?: boolean }).plainWords
        ? [
            {
              threadId: "invoices",
              messageId: "message",
              projectId: "project-render",
              source: "assistant",
              snippet: "I fixed how each invoice line is rounded.",
              messageCreatedAt: DateTime.makeUnsafe("2026-03-17T19:12:28.000Z"),
              quality: 1,
            },
          ]
        : [],
    }),
  );
  using _environment = environment();
  await using app = await open();
  await ask("which chat fixed the rounding of invoices");
  await expect.element(first()).toMatchTextContent("I fixed how each invoice line is rounded.");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/invoices`),
  );
});

it("puts what was picked for the same words first the next time", async () => {
  using _environment = environment();
  await using _app = await open();
  await ask("map");
  await page.getByRole("option", { name: /^Plan the north ridge map/ }).click();
  await ask("the maps");
  await expect.element(first()).toMatchTextContent("Plan the north ridge map");
});

it("puts work into the message field and sends nothing", async () => {
  using _environment = environment();
  await using _app = await open();
  await ask("three agents on the login bug");
  await expect.element(first()).toMatchTextContent("3 agents");
  const sent = dispatchedCommands().length;
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText("the login bug").first()).toBeVisible();
  await expect.element(page.getByRole("dialog")).toBeVisible();
  expect(
    dispatchedCommands()
      .slice(sent)
      .filter(({ type }) => type.startsWith("message.")),
  ).toEqual([]);
});

it("shows at most five useful things while the field is empty", async () => {
  using _environment = environment([
    ...THREADS,
    ...Array.from({ length: 9 }, (_, at) => chat(`more-${at}`, `Trail ${at}`)),
  ]);
  await using _app = await open();
  openCommandPalette({});
  await expect.element(first()).toBeVisible();
  await expect.poll(() => rows().elements().length).toBe(5);
});

it("fits a phone", async () => {
  using _environment = environment();
  await using _app = await open(390);
  await ask("notifications");
  await expect.element(page.getByRole("switch").first()).toBeVisible();
  const box = page.getByTestId("command-palette").element();
  expect(box.scrollWidth).toBeLessThanOrEqual(box.clientWidth);
});

const means = (name: string) =>
  answerRpc(WS_METHODS.foxChoose, (input: never) => {
    const { names } = input as { readonly names: ReadonlyArray<string> };
    const at = names.findIndex((label) => label.includes(name));
    return Effect.succeed({
      likely: at < 0 ? [] : names.map((_, index) => (index === at ? 1 : 0)),
    });
  });

it("adds what the local model understood", async () => {
  using _model = means("usage");
  using _environment = environment();
  await using app = await open();
  await ask("zzqx blorp");
  await expect.element(first()).toMatchTextContent(/usage/i);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(app.router.state.location.pathname).toContain("usage"));
});

it("asks by name before it changes something only the model understood", async () => {
  using _model = means("Archive");
  using _environment = environment();
  await using _app = await open();
  await ask("archiv thing for ridge walkers");
  await expect.element(first()).toMatchTextContent("Archive");
  const sent = dispatchedCommands().length;
  await userEvent.keyboard("{Enter}");
  const question = page.getByRole("alertdialog");
  await expect.element(question).toMatchTextContent("Plan the north ridge map");
  expect(dispatchedCommands().slice(sent)).toEqual([]);
});

const everything = { goals: true, runSteps: true, reviewOrder: true, taughtTasks: true };

it.each([
  ["keep going until the tests pass", "Until it is done"],
  ["what should I check first", "Review changes by importance"],
  ["go back to an earlier step", "Go through the steps"],
  ["record what I do", "Teach a task"],
  ["run monthly report", "Run monthly-report"],
])("understands %s, and shows its action once under its own name", async (words, title) => {
  using _tasks = answerTaughtTasks();
  setTaughtTasks(quietState);
  using _environment = environment(THREADS, everything);
  await using _app = await open();
  await ask(words);
  await expect.element(first()).toMatchTextContent(title);
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByTestId("command-palette")).not.toBeInTheDocument();

  await ask(title);
  await expect.element(first()).toMatchTextContent(title);
  await expect.element(rows().getByText(title, { exact: true })).toBeVisible();
});

it("asks before it runs a task that only the model understood", async () => {
  using _tasks = answerTaughtTasks();
  setTaughtTasks(quietState);
  using _model = means("monthly-report");
  using _environment = environment(THREADS, everything);
  await using _app = await open();
  await ask("report thing for ridge walkers");
  await expect.element(first()).toMatchTextContent("Run monthly-report");
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByRole("alertdialog")).toMatchTextContent("Run monthly-report?");
});
