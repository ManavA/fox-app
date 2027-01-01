import { AuthSessionId, ScheduledTaskId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { Bot, BotAction, BotList } from "@t3tools/contracts/bots";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/components/ChatView";
import "~/index.css";
import {
  answerRpc,
  type FakeDriver,
  installFakeEnvironment,
  PROJECT_ID,
  threadWithHistory,
} from "../../../test/fakeEnvironment";
import { openApp } from "../../../test/openApp";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- The socket is the only fake layer.
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

const bot = (change: Partial<Bot> = {}): Bot => ({
  botId: "bot:morning",
  kind: "own",
  name: "Morning summary",
  icon: "sun",
  role: "Be short.",
  agent: { instanceId: ProviderInstanceId.make("codex"), model: "test-model" },
  mode: "approval-required",
  projectId: PROJECT_ID,
  runsPerDay: 4,
  minutesPerRun: 30,
  notes: "Shop ships on Mondays.",
  homeThreadId: ThreadId.make("home"),
  state: "on",
  version: 3,
  routines: [
    {
      taskId: ScheduledTaskId.make("task"),
      title: "What changed",
      prompt: "Say what changed.",
      when: { type: "time", timeOfDay: "09:00", weekdays: [1, 2, 3, 4, 5] },
      enabled: true,
      threadId: null,
      nextRunAt: null,
      lastRunAt: null,
      lastRunFailed: false,
      last: { kind: "bot_limit", at: "2026-12-31T10:00:00.000Z", detail: null },
    },
  ],
  recentNotes: [
    {
      noteId: 7,
      threadId: ThreadId.make("home"),
      text: "The price list is in docs.",
      at: "2026-12-31T09:00:00.000Z",
    },
  ],
  runsToday: 4,
  usage: { runs: 9, minutes: 41, tokens: 120_000, tokensPartial: true, costUsd: null },
  ...change,
});

// The app keeps its subscription from one test to the next.
let latest: BotList;
const readers = new Set<Queue.Queue<BotList>>();

/** A computer with Bots: it takes each action down and shows what the test says comes of it. */
function botComputer(first: BotList) {
  const actions: Array<BotAction> = [];
  let answer: (action: BotAction) => Bot | null = () => null;
  const show = (list: BotList) => {
    latest = list;
    for (const reader of readers) Queue.offerUnsafe(reader, list);
  };
  show(first);
  const list = answerRpc(WS_METHODS.botSubscribe, () =>
    Stream.unwrap(
      Effect.map(Queue.unbounded<BotList>(), (reader) => {
        readers.add(reader);
        Queue.offerUnsafe(reader, latest);
        return Stream.fromQueue(reader);
      }),
    ),
  );
  const act = answerRpc(WS_METHODS.botAction, (input) =>
    Effect.sync(() => {
      actions.push(input as BotAction);
      return answer(input as BotAction);
    }),
  );
  return {
    actions,
    show,
    answerWith: (next: typeof answer) => {
      answer = next;
    },
    [Symbol.dispose]: () => {
      list[Symbol.dispose]();
      act[Symbol.dispose]();
    },
  };
}
const button = (name: string) => page.getByRole("button", { name, exact: true });

it("a sentence becomes a Bot whose routine is off, and the Bot then stands in the sidebar", async () => {
  await page.viewport(1280, 900);
  using _environment = installFakeEnvironment([threadWithHistory("home", 1)], { bots: true });
  using computer = botComputer({ bots: [], mayDecide: true });
  computer.answerWith(() => {
    const made = bot();
    computer.show({ bots: [made], mayDecide: true });
    return made;
  });
  await using _app = await openApp("/bots");
  await expect.element(page.getByRole("heading", { name: "Make a Bot" })).toBeVisible();
  expect(page.getByTestId("sidebar-bots").query()).toBeNull();

  await page
    .getByLabelText("What should it do?")
    .fill("Every weekday at 9, tell me what changed here");
  await button("Next").click();
  await expect.element(page.getByLabelText("What to do")).toHaveValue("Tell me what changed here");
  await expect.element(page.getByText("Starts turned off.", { exact: false })).toBeVisible();
  await button("Make").click();

  await expect
    .element(page.getByRole("heading", { name: "Morning summary" }).first())
    .toBeVisible();
  expect(computer.actions).toMatchObject([
    {
      action: "make",
      profile: {
        name: "Tell me what changed here",
        mode: "approval-required",
        projectId: PROJECT_ID,
        runsPerDay: 4,
        minutesPerRun: 30,
      },
      routine: {
        prompt: "Tell me what changed here",
        when: { type: "time", timeOfDay: "09:00", weekdays: [1, 2, 3, 4, 5] },
      },
    },
  ]);
  await expect.element(page.getByTestId("sidebar-bots")).toBeVisible();
});

it("a Bot's page says why a run did not start, and sends what the person decides", async () => {
  await page.viewport(390, 800);
  using _environment = installFakeEnvironment([threadWithHistory("home", 1)], { bots: true });
  using computer = botComputer({ bots: [bot()], mayDecide: true });
  await using _app = await openApp("/bots?bot=bot:morning");
  await expect
    .element(page.getByText("the runs of this day are used up", { exact: false }))
    .toBeVisible();
  await expect.element(page.getByText("Today: 4 of 4 routine runs")).toBeVisible();
  await button("Try once").click();
  await page.getByRole("switch", { name: "What changed" }).click();
  await button("Undo the note: The price list is in docs.").click();
  await button("Pause").click();
  await vi.waitFor(() =>
    expect(computer.actions.map(({ action }) => action)).toEqual([
      "try-routine",
      "turn-routine-off",
      "undo-note",
      "pause",
    ]),
  );

  await page.getByLabelText("Role", { exact: true }).fill("Be very short.");
  await button("Save").click();
  await vi.waitFor(() =>
    expect(computer.actions.at(-1)).toMatchObject({
      action: "change",
      version: 3,
      profile: { role: "Be very short.", name: "Morning summary" },
      notes: "Shop ships on Mondays.",
    }),
  );

  await page.getByLabelText("Role", { exact: true }).fill("Be long.");
  computer.show({ bots: [bot({ version: 4, notes: "New." })], mayDecide: true });
  await expect
    .element(page.getByText("The Bot changed in the meantime.", { exact: false }))
    .toBeVisible();
  await expect.element(button("Save")).toBeDisabled();
  await button("Discard changes").click();
  await expect.element(page.getByLabelText("Notes", { exact: true })).toHaveValue("New.");
});

it("a Bot's chat stands under the Bot, names its permission and offers no other", async () => {
  await page.viewport(1280, 900);
  using _environment = installFakeEnvironment(
    [threadWithHistory("home", 1), threadWithHistory("ordinary", 1)],
    { bots: true },
  );
  using computer = botComputer({ bots: [bot()], mayDecide: true });
  await using _app = await openApp("/");
  await page.getByTestId("sidebar-bots").getByText("Morning summary").click();
  const bar = page.getByTestId("bot-chat-bar");
  await expect.element(bar.getByText("Supervised")).toBeVisible();
  await expect.element(bar.getByText("The price list is in docs.", { exact: false })).toBeVisible();
  expect(document.querySelectorAll("[data-thread-item]").length).toBeLessThanOrEqual(1);
  await bar.getByRole("button", { name: "Bot settings" }).click();
  await expect.element(button("Pause")).toBeVisible();
  expect(computer.actions).toEqual([]);
});

it("an app that may not decide says so and can only pause", async () => {
  await page.viewport(1280, 900);
  using _environment = installFakeEnvironment([threadWithHistory("home", 1)], { bots: true });
  const asks: Array<unknown> = [];
  using _access = answerRpc(WS_METHODS.planAccess, (input) =>
    Effect.sync(() => void asks.push(input)),
  );
  using _computer = botComputer({
    bots: [bot()],
    mayDecide: false,
    ask: "possible",
    askers: [{ sessionId: AuthSessionId.make("phone"), label: "Phone", address: null }],
  });
  await using _app = await openApp("/bots?bot=bot:morning");
  await button("Ask").click();
  await vi.waitFor(() => expect(asks).toEqual([{ action: "ask" }]));
  await expect.element(button("Try once")).toBeDisabled();
  await expect.element(button("Delete").first()).toBeDisabled();
  await expect.element(page.getByLabelText("Role", { exact: true })).toBeDisabled();
  await expect.element(button("Pause")).toBeEnabled();
});
