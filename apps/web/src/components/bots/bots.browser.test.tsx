import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { AuthSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { Bot, BotAction, BotList } from "@t3tools/contracts/bots";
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
  ENVIRONMENT_ID,
  type FakeDriver,
  installFakeEnvironment,
  PROJECT_ID,
  threadWithHistory,
} from "../../../test/fakeEnvironment";
import { useComposerDraftStore } from "~/composerDraftStore";
import { openApp } from "../../../test/openApp";
import { act } from "../../../test/render";
import {
  newChatPath,
  picturesOf,
  promptOf,
  sampleBot,
  startNewChat,
} from "../../../test/sampleBot";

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
    const made = sampleBot();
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
  using computer = botComputer({ bots: [sampleBot()], mayDecide: true });
  await using _app = await openApp("/bots?bot=bot:morning");
  await expect
    .element(page.getByText("the runs of this day are used up", { exact: false }))
    .toBeVisible();
  await expect.element(page.getByText("Today: 4 of 4 routine runs")).toBeVisible();
  const bot = sampleBot();
  const quiet = {
    ...bot.routines[0]!,
    foundNothing: true,
    last: { kind: "started", at: "2026-12-31T10:00:00.000Z", detail: null },
  };
  computer.show({ bots: [{ ...bot, routines: [quiet] }], mayDecide: true });
  await expect.element(page.getByText(/^Checked .*, nothing new$/)).toBeVisible();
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
  computer.show({ bots: [sampleBot({ version: 4, notes: "New." })], mayDecide: true });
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
  using computer = botComputer({ bots: [sampleBot()], mayDecide: true });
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

it("a Bot picked for a new chat goes on in its own chat with what was written", async () => {
  await page.viewport(390, 800);
  using _environment = installFakeEnvironment([threadWithHistory("home", 1)], { bots: true });
  using _computer = botComputer({ bots: [sampleBot()], mayDecide: true });
  await using _app = await openApp(newChatPath, () => startNewChat("What is new?"));
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  document.querySelector<HTMLElement>('[data-chat-provider-model-picker="true"]')!.click();
  await page
    .getByRole("region", { name: "Bots" })
    .getByRole("button", { name: "Morning summary" })
    .click();
  await expect.element(page.getByTestId("bot-chat-bar")).toBeVisible();
  expect(promptOf(scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("home")))).toBe("What is new?");
});

it("an app that may not decide says so and can only pause", async () => {
  await page.viewport(1280, 900);
  using _environment = installFakeEnvironment([threadWithHistory("home", 1)], { bots: true });
  const asks: Array<unknown> = [];
  using _access = answerRpc(WS_METHODS.planAccess, (input) =>
    Effect.sync(() => void asks.push(input)),
  );
  using _computer = botComputer({
    bots: [sampleBot()],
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

it("the page shows the new Bot before the list has it", async () => {
  await page.viewport(1280, 900);
  using _environment = installFakeEnvironment([threadWithHistory("home", 1)], { bots: true });
  using computer = botComputer({ bots: [], mayDecide: true });
  computer.answerWith(() => sampleBot());
  await using _app = await openApp("/bots?make=true");
  await page.getByLabelText("What should it do?").fill("Every day at 9, say what changed");
  await button("Next").click();
  await button("Make").click();
  await expect.element(button("Pause")).toBeVisible();
  expect(page.getByText("This Bot is gone.").query()).toBeNull();
});

it("a routine switched off and on again is the same, and the form says what it lacks", async () => {
  await page.viewport(1280, 900);
  using _environment = installFakeEnvironment([threadWithHistory("home", 1)], { bots: true });
  using _computer = botComputer({ bots: [], mayDecide: true });
  await using _app = await openApp("/bots?make=true");
  await page.getByLabelText("What should it do?").fill("Every day at 9, say what changed");
  await button("Next").click();
  const add = page.getByRole("switch", { name: "Add a routine" });
  await add.click();
  await add.click();
  const task = page.getByLabelText("What to do");
  await expect.element(task).toHaveValue("Say what changed");
  await task.fill("");
  await expect.element(button("Make")).toBeDisabled();
  await expect.element(page.getByText("Write what the routine should do.")).toBeVisible();
});

it("a routine that is being written stays when the page is left", async () => {
  await page.viewport(1280, 900);
  using _environment = installFakeEnvironment([threadWithHistory("home", 1)], { bots: true });
  using computer = botComputer({ bots: [sampleBot()], mayDecide: true });
  await using app = await openApp("/bots?bot=bot:morning");
  const leaveAndReturn = async () => {
    await act(() => app.router.navigate({ href: `/${ENVIRONMENT_ID}/home` }));
    await expect.element(page.getByText("Today: 4 of 4 routine runs")).not.toBeInTheDocument();
    await act(() => app.router.navigate({ href: "/bots?bot=bot:morning" }));
  };
  const task = page.getByLabelText("What to do");
  await button("Add").click();
  await task.fill("Read the new issues");
  await leaveAndReturn();
  await expect.element(task).toHaveValue("Read the new issues");
  await button("Cancel").click();
  await button("Add").click();
  await expect.element(task).toHaveValue("");
  await button("Cancel").click();

  await button("Edit").click();
  await task.fill("Say what changed since Monday");
  await leaveAndReturn();
  await expect.element(task).toHaveValue("Say what changed since Monday");
  computer.answerWith(() => sampleBot());
  await page.getByRole("listitem").getByRole("button", { name: "Save", exact: true }).click();
  await expect.element(button("Edit")).toBeVisible();
  expect(computer.actions).toMatchObject([
    { action: "save-routine", routine: { prompt: "Say what changed since Monday" } },
  ]);
});

it("a note that comes or goes meanwhile leaves an open change as it is", async () => {
  await page.viewport(390, 800);
  using _environment = installFakeEnvironment([threadWithHistory("home", 1)], { bots: true });
  using computer = botComputer({ bots: [sampleBot()], mayDecide: true });
  await using _app = await openApp("/bots?bot=bot:morning");
  await page.getByLabelText("Role", { exact: true }).fill("Be long.");
  computer.show({
    bots: [sampleBot({ notes: "Shop ships on Mondays.\n- New.", recentNotes: [] })],
    mayDecide: true,
  });
  await expect
    .element(page.getByText("The price list is in docs.").first())
    .not.toBeInTheDocument();
  await button("Save").click();
  await vi.waitFor(() =>
    expect(computer.actions).toMatchObject([
      { action: "change", version: 3, notesFrom: "Shop ships on Mondays." },
    ]),
  );
});

it("without an agent or a project the page has the way to one", async () => {
  await page.viewport(1280, 900);
  using _environment = installFakeEnvironment([threadWithHistory("home", 1)], {
    bots: true,
    providers: [],
  });
  using _computer = botComputer({ bots: [], mayDecide: true });
  await using app = await openApp("/bots?make=true");
  await button("Connect an agent").click();
  await vi.waitFor(() =>
    expect(app.router.state.location).toMatchObject({
      pathname: "/welcome",
      search: { connect: true },
    }),
  );
});

it("the folded Bots still say that one needs the person, and no Bots take no room", async () => {
  await page.viewport(1280, 900);
  const asking = threadWithHistory("home", 1);
  const waits = {
    status: "waiting",
    pendingRuntimeRequest: {
      id: "request",
      kind: "command",
      createdAt: "2026-12-31T09:00:00.000Z",
      status: "pending",
    } as never,
  } as const;
  using _environment = installFakeEnvironment(
    [{ ...asking, shell: { ...asking.shell, ...waits } }, threadWithHistory("other", 1)],
    { bots: true },
  );
  using computer = botComputer({ bots: [sampleBot()], mayDecide: true });
  await using _app = await openApp("/");
  const group = page.getByTestId("sidebar-bots");
  await expect.element(group.getByText("Needs you")).toBeVisible();
  await group.getByRole("button", { name: /^Bots/u }).click();
  await expect.element(group.getByText("Morning summary")).not.toBeInTheDocument();
  await expect.element(group.getByText("Needs you")).toBeVisible();
  await group.getByRole("button", { name: /^Bots/u }).click();
  computer.show({ bots: [], mayDecide: true });
  await expect.element(group).not.toBeInTheDocument();
  const empty = [...document.querySelectorAll('[data-slot="sidebar-group"]')].filter(
    (element) => element.childElementCount === 0,
  );
  expect(empty).toEqual([]);
});

it("the search of the model picker finds Bots, and a picked Bot gets the picture too", async () => {
  await page.viewport(390, 800);
  using _environment = installFakeEnvironment([threadWithHistory("home", 1)], { bots: true });
  using _computer = botComputer({
    bots: [sampleBot(), sampleBot({ botId: "bot:two", name: "Release watch" })],
    mayDecide: true,
  });
  const home = scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("home"));
  useComposerDraftStore.getState().clearComposerContent(home);
  await using _app = await openApp(newChatPath, () => startNewChat("", ["shot.png"]));
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  document.querySelector<HTMLElement>('[data-chat-provider-model-picker="true"]')!.click();
  const bots = page.getByRole("region", { name: "Bots" });
  await page.getByPlaceholder("Search models...").fill("morning");
  await expect.element(bots.getByText("Release watch")).not.toBeInTheDocument();
  await bots.getByRole("button", { name: "Morning summary" }).click();
  await expect.element(page.getByTestId("bot-chat-bar")).toBeVisible();
  expect(picturesOf(home)).toEqual(["shot.png"]);
});

it("a Bot's chat shows its agent, which only its page changes", async () => {
  await page.viewport(1280, 900);
  using _environment = installFakeEnvironment([threadWithHistory("home", 1)], { bots: true });
  using _computer = botComputer({ bots: [sampleBot()], mayDecide: true });
  await using _app = await openApp("/");
  await page.getByTestId("sidebar-bots").getByText("Morning summary").click();
  await expect.element(page.getByTestId("bot-chat-bar")).toBeVisible();
  await vi.waitFor(() =>
    expect(
      document.querySelector<HTMLButtonElement>('[data-chat-provider-model-picker="true"]'),
    ).toHaveProperty("disabled", true),
  );
});

it("words that wait in the Bot's chat stay, and the person hears where theirs are", async () => {
  await page.viewport(390, 800);
  using _environment = installFakeEnvironment([threadWithHistory("home", 1)], { bots: true });
  using _computer = botComputer({ bots: [sampleBot()], mayDecide: true });
  const home = scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("home"));
  useComposerDraftStore.getState().setPrompt(home, "Older words");
  await using _app = await openApp(newChatPath, () => startNewChat("Newer words"));
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  document.querySelector<HTMLElement>('[data-chat-provider-model-picker="true"]')!.click();
  await page
    .getByRole("region", { name: "Bots" })
    .getByRole("button", { name: "Morning summary" })
    .click();
  await expect
    .element(page.getByText("stays in your new chat", { exact: false }).first())
    .toBeVisible();
  expect(promptOf(home)).toBe("Older words");
});
