import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { MemoryError } from "@t3tools/contracts/memory";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { EXAMPLE_AGENT_INSTANCE_ID } from "@t3tools/contracts/sampleProject";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/components/ChatView";
import "~/index.css";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import {
  answerRpc,
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  type FakeDriver,
  installFakeEnvironment,
  PROJECT_ID,
  threadWithHistory,
} from "../../../test/fakeEnvironment";
import { sampleBot } from "../../../test/sampleBot";
import { openApp } from "../../../test/openApp";
import { startMainAppLocationTracking } from "../sidebar/mainAppLocation";
import { searchableSettingPlace } from "../settings/settingsSearch";
import { type FeaturePlace, FEATURES } from "./features";
import { forgetSample, readSample } from "./tourStore";
import { finishFeature, noteBeta, showFeature, THIS_BETA } from "./walkthroughStore";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Stands in for the server connection.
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

const chat = threadWithHistory("sample-chat", 1);
const EXAMPLE = {
  ...CODEX_PROVIDER,
  instanceId: EXAMPLE_AGENT_INSTANCE_ID,
  models: [{ ...CODEX_PROVIDER.models[0]!, slug: "fix", name: "Example (fix a test)" }],
};
const played = (run: string) =>
  threadWithHistory("sample-chat", 1, { instanceId: EXAMPLE_AGENT_INSTANCE_ID, model: run });
const card = page.getByRole("region", { name: "Walkthrough" });

async function open(
  path: string,
  {
    shown = chat,
    windowLayout = "tabs",
    sampleProject = true,
  }: {
    readonly shown?: typeof chat;
    readonly windowLayout?: "tabs" | "classic";
    readonly sampleProject?: boolean;
  } = {},
) {
  const environment = installFakeEnvironment([shown], {
    providers: [CODEX_PROVIDER, EXAMPLE],
    sampleProject,
    bots: true,
  });
  const bots = answerRpc(WS_METHODS.botSubscribe, () =>
    Stream.make({ bots: [sampleBot()], mayDecide: true }).pipe(Stream.concat(Stream.never)),
  );
  const app = await openApp(path, () =>
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      windowLayout,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    }),
  );
  return {
    router: app.router,
    [Symbol.asyncDispose]: async () => {
      localStorage.removeItem("fox:walkthrough:v1");
      showFeature(null);
      forgetSample();
      bots[Symbol.dispose]();
      await app[Symbol.asyncDispose]();
      environment[Symbol.dispose]();
    },
  };
}

const show = (id: string, step: number, planId: string | null = null) =>
  showFeature({
    id,
    step,
    environmentId: ENVIRONMENT_ID,
    projectId: PROJECT_ID,
    chats: [],
    draft: null,
    planId,
  });

/** The address of a place that needs no answer, message or plan of the sample. */
const addressOf = (place: FeaturePlace) =>
  place.kind === "setting"
    ? searchableSettingPlace(place.id)
    : place.kind === "page"
      ? { to: place.to, ...(place.search === undefined ? {} : { search: place.search }) }
      : place.kind === "chat" || (place.kind === "answer" && place.hasChanges === undefined)
        ? { to: `/${ENVIRONMENT_ID}/${chat.id}` }
        : null;

/** These rows and the notes come from answers that the stand-in server does not give. features.test.ts looks for them in the source. */
const NEEDS_SERVER = [
  "saved-skills",
  "learning",
  "decision-engine",
  "local-models",
  "super-agent-mode",
];

const PLACES = FEATURES.flatMap(({ id, steps }) =>
  steps.flatMap(({ place }, step) => {
    const address = addressOf(place);
    return address === null ||
      (place.kind === "page" && (place.anchor === undefined || place.to === "/memory")) ||
      (place.kind === "setting" && NEEDS_SERVER.includes(place.id))
      ? []
      : [{ id, step, address }];
  }),
);

it.each(PLACES)("finds the place of $id, step $step", async ({ id, step, address }) => {
  await page.viewport(1280, 800);
  await using app = await open("/");
  show(id, step);
  await app.router.navigate(address as never);
  await vi.waitFor(() => expect(document.querySelector("[data-tour-target]")).not.toBeNull(), {
    timeout: 8_000,
  });
  await expect.element(card).toBeVisible();
});

it("marks only what came with the update, and what the person has seen", async () => {
  await page.viewport(1280, 800);
  noteBeta(THIS_BETA, true);
  finishFeature("memory");
  await using _app = await open("/walkthrough");
  const item = (id: string) => document.querySelector(`[data-feature="${id}"]`);
  await vi.waitFor(() => expect(item("outside-agents")?.textContent).toContain("New"));
  expect(item("commander")?.textContent).not.toContain("New");
  expect(item("memory")?.querySelector('[aria-label="Seen"]')).not.toBeNull();
  expect(item("race")?.textContent).not.toContain("New");
});

it("goes back to the list with Escape, and keeps the feature open to see", async () => {
  await page.viewport(1280, 800);
  await using app = await open("/walkthrough");
  await page.getByRole("button", { name: "Show me: Skills" }).click();
  await expect.element(card.getByText("1 of 2")).toBeVisible();
  await card.getByRole("button", { name: "Next" }).click();
  await expect.element(card.getByText("2 of 2")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(app.router.state.location.pathname).toBe("/walkthrough"));
  await expect.element(card).not.toBeInTheDocument();
  expect(document.querySelector('[data-feature="skills"] [aria-label="Seen"]')).toBeNull();
});

it.each([390, 778, 1280, 1920])("shows every card whole at %i", async (width) => {
  await page.viewport(width, 800);
  await using _app = await open("/walkthrough");
  await vi.waitFor(() =>
    expect(document.querySelectorAll("[data-feature]")).toHaveLength(FEATURES.length),
  );
  for (const item of document.querySelectorAll<HTMLElement>("[data-feature]")) {
    const { left, right } = item.getBoundingClientRect();
    expect(left).toBeGreaterThanOrEqual(0);
    expect(right).toBeLessThanOrEqual(width);
    expect(item.scrollWidth).toBeLessThanOrEqual(item.clientWidth + 8);
  }
});

const cardOf = (id: string) =>
  page.elementLocator(document.querySelector(`[data-feature="${id}"]`)!);
const CHAT = `/${ENVIRONMENT_ID}/${chat.id}`;

it("goes back to the chat when the list is closed", async () => {
  await page.viewport(1280, 800);
  await using app = await open(CHAT);
  using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(app.router) };
  await app.router.navigate({ to: "/walkthrough" });
  await expect.element(page.getByText(/^Look at these in any order/u)).toBeVisible();
  expect(document.querySelector("[data-timeline-root]")).not.toBeNull();
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(app.router.state.location.pathname).toBe(CHAT));
});

it("offers in the Classic layout only what is there", async () => {
  await page.viewport(1280, 800);
  await using _app = await open("/walkthrough", { windowLayout: "classic" });
  await expect.element(page.getByRole("button", { name: "Show me: Commander" })).toBeVisible();
  for (const id of ["beside", "changes", "terminals", "browser"]) {
    await expect.element(cardOf(id).getByText("This needs tabs, which are off.")).toBeVisible();
    expect(
      cardOf(id)
        .getByRole("button", { name: /^Show me/u })
        .query(),
    ).toBeNull();
  }
  await cardOf("terminals").getByText("Open the setting").click();
  await expect.element(page.getByRole("switch", { name: "Tabs" })).toBeVisible();
});

it("offers no card that needs a computer where there is none for the sample", async () => {
  await page.viewport(1280, 800);
  await using _app = await open("/walkthrough", { sampleProject: false });
  await expect
    .element(page.getByRole("button", { name: "Show me: Colors and style" }))
    .toBeVisible();
  await expect
    .element(cardOf("commander").getByText("To see this, open Fox on your computer."))
    .toBeVisible();
  expect(
    cardOf("commander")
      .getByRole("button", { name: /^Show me/u })
      .query(),
  ).toBeNull();
});

const ASKS = /^Press the arrow to send this message/u;

it.each(["beside", "terminals", "browser"])("asks for a message before it shows %s", async (id) => {
  await page.viewport(1280, 800);
  await using _app = await open("/", { shown: { ...chat, projectId: "other" as never } });
  show(id, 0);
  await expect.element(card.getByText(ASKS)).toBeVisible();
});

it.each([
  ["note", "changes"],
  ["note", "steps"],
  ["fix", "changes"],
  ["fix", "steps"],
])("after the recorded %s, asks for a change only where there is none: %s", async (run, id) => {
  await page.viewport(1280, 800);
  await using _app = await open(CHAT, { shown: played(run) });
  show(id, 0);
  await expect.element(card).toBeVisible();
  if (run === "note") await expect.element(card.getByText(ASKS)).toBeVisible();
  else await expect.element(card.getByText(ASKS)).not.toBeInTheDocument();
});

it("says that notes need FoxDB instead of offering to write one", async () => {
  await page.viewport(1280, 800);
  using _list = answerRpc(WS_METHODS.memoryList, () =>
    Effect.fail(new MemoryError({ reason: "missing" })),
  );
  await using _app = await open("/memory");
  show("memory", 0);
  await expect.element(card.getByText(/^Check FoxDB in Settings/u)).toBeVisible();
  await expect.element(card.getByRole("button", { name: "Next" })).toBeVisible();
  expect(card.getByRole("button", { name: "Write a note" }).query()).toBeNull();
  expect(card.getByRole("button", { name: "Show the place again" }).query()).toBeNull();
});

it("speaks of the button that it marks when the plan is on already", async () => {
  await page.viewport(1280, 800);
  await using _app = await open("/");
  const plan = document.createElement("div");
  plan.dataset.planId = "plan-1";
  plan.style.cssText = "position:fixed;left:500px;top:300px;z-index:50";
  plan.innerHTML = '<button data-tour="plan-off">Turn off</button>';
  document.body.append(plan);
  using _plan = { [Symbol.dispose]: () => plan.remove() };
  show("commander", 2, "plan-1");
  await expect.element(card.getByText(/^Leave the plan on/u)).toBeVisible();
  expect(plan.firstElementChild!.hasAttribute("data-tour-target")).toBe(true);
  plan.innerHTML = '<button data-tour="plan-on">Turn on</button>';
  await expect.element(card.getByText(/^Press "Turn on"/u)).toBeVisible();
  expect(plan.firstElementChild!.hasAttribute("data-tour-target")).toBe(true);
});

it("keeps the open card to its own window", async () => {
  await page.viewport(1280, 800);
  await using _app = await open("/");
  show("terminals", 0);
  await expect.element(card).toBeVisible();
  expect(JSON.stringify({ ...localStorage })).not.toContain("terminals");
  expect(JSON.stringify({ ...sessionStorage })).toContain("terminals");
});

it("leaves Escape to a terminal that has the keys", async () => {
  await page.viewport(1280, 800);
  await using _app = await open(CHAT);
  const terminal = document.createElement("div");
  terminal.dataset.terminalOwner = "drawer";
  terminal.innerHTML = "<textarea></textarea>";
  document.body.append(terminal);
  using _terminal = { [Symbol.dispose]: () => terminal.remove() };
  const keys: string[] = [];
  terminal.addEventListener("keydown", ({ key }) => keys.push(key));
  show("terminals", 0);
  await expect.element(card).toBeVisible();
  terminal.querySelector("textarea")!.focus();
  await userEvent.keyboard("{Escape}");
  expect(keys).toEqual(["Escape"]);
  await expect.element(card).toBeVisible();
});

it("remembers the sample that a card made, and puts the error back only after a question", async () => {
  await page.viewport(1280, 800);
  const asked: unknown[] = [];
  let isFixed = true;
  using _create = answerRpc(WS_METHODS.sampleCreate, (input) => {
    asked.push(input);
    if ((input as { putErrorBack?: boolean }).putErrorBack) isFixed = false;
    return Effect.succeed({
      projectId: PROJECT_ID,
      workspaceRoot: "/sample",
      hasGit: true,
      isFixed,
    });
  });
  await using _app = await open("/walkthrough", { shown: played("note") });
  await page.getByRole("button", { name: "Show me: See and undo changes" }).click();
  await page.getByRole("button", { name: "Start again" }).click();
  await expect.element(card.getByText(ASKS)).toBeVisible();
  expect(asked).toMatchObject([{ withExample: true }, { putErrorBack: true }]);
  expect(readSample()).toMatchObject({ projectId: PROJECT_ID });
});

it("offers to remove the sample plan when the first project is gone", async () => {
  await page.viewport(1280, 800);
  using _status = answerRpc(WS_METHODS.sampleStatus, () =>
    Effect.succeed({ sample: null, parentPath: "/home", hasPlan: true }),
  );
  await using _app = await open("/help");
  await expect.element(page.getByRole("button", { name: "Remove the sample" })).toBeVisible();
});

it("goes on as soon as the answer is there", async () => {
  await page.viewport(1280, 800);
  const other = { ...threadWithHistory("other-chat", 1), projectId: "other" as never };
  await using _app = await open(`/${ENVIRONMENT_ID}/${other.id}`, { shown: other });
  show("terminals", 0);
  await expect.element(card.getByText(ASKS)).toBeVisible();
  using _answered = installFakeEnvironment([other, chat], {
    providers: [CODEX_PROVIDER, EXAMPLE],
    sampleProject: true,
  });
  await expect.element(card.getByText(/^Press "Split"/u)).toBeVisible();
});

it("speaks of what stands on the page while a Bot is made", async () => {
  await page.viewport(1280, 900);
  await using _app = await open("/walkthrough");
  await page.getByRole("button", { name: "Show me: Bots" }).click();
  await expect.element(card.getByText(/^Press "Make a Bot"/u)).toBeVisible();
  await card.getByRole("button", { name: "Next" }).click();
  await expect.element(card.getByText(/^Write what the Bot should do/u)).toBeVisible();
  await vi.waitFor(() => {
    // The mark and the card get their places together.
    const form = document.querySelector('[data-tour="bot-sentence"]')!.getBoundingClientRect();
    const mark = document.querySelector("[data-tour-spot]");
    expect(mark?.getBoundingClientRect().top).toBe(form.top - 6);
    const box = card.element().getBoundingClientRect();
    for (const name of ["Pull request reviewer", "Dependency keeper", "Researcher"]) {
      const start = page.getByText(name, { exact: true }).element().closest("button")!;
      const other = start.getBoundingClientRect();
      const apart =
        box.top >= other.bottom ||
        box.bottom <= other.top ||
        box.left >= other.right ||
        box.right <= other.left;
      expect(apart, name).toBe(true);
    }
  });
  await page.getByLabelText("What should it do?").fill("Every weekday at 9, tell me what changed");
  await page
    .elementLocator(document.querySelector('[data-tour="bot-sentence"]')!)
    .getByRole("button", { name: "Next" })
    .click();
  await expect.element(card.getByText(/^Read what Fox filled in/u)).toBeVisible();
  await card.getByRole("button", { name: "Next" }).click();
  await expect.element(card.getByText(/^Turn the routine on/u)).toBeVisible();
  expect(
    document.querySelector('[data-tour="bot-routine"]')!.hasAttribute("data-tour-target"),
  ).toBe(true);
});
