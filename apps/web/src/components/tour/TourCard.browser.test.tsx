import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { EXAMPLE_AGENT_INSTANCE_ID } from "@t3tools/contracts/sampleProject";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  NodeId,
  RuntimeRequestId,
} from "@t3tools/contracts/baseSchemas";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/components/ChatView";
import "~/index.css";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import {
  answerRpc,
  CODEX_PROVIDER,
  type FakeDriver,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  PROJECT_ID,
  publishLaunchedThread,
  threadWithHistory,
} from "../../../test/fakeEnvironment";
import { openApp } from "../../../test/openApp";
import { openSampleTour } from "../../../test/sampleTour";
import { TOUR_STEPS } from "./tour.logic";
import { readTour, saveTour, tellTour } from "./tourStore";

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
const card = page.getByRole("region", { name: "Walkthrough" });
const inCard = (name: string) => card.getByRole("button", { name, exact: true });

async function open(
  path = `/${ENVIRONMENT_ID}/${chat.id}`,
  providers = [CODEX_PROVIDER],
  shown = chat,
  look: "standard" | "terminal" = "standard",
) {
  const environment = installFakeEnvironment([shown], {
    providers,
    sampleProject: true,
    settings: {
      providerInstances: {
        [EXAMPLE_AGENT_INSTANCE_ID]: { driver: "codex", enabled: true },
        codex: { driver: "codex", enabled: providers.some(({ enabled }) => enabled) },
      },
    },
  });
  const app = await openApp(path, () =>
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      windowLayout: "tabs",
      look,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    }),
  );
  return {
    [Symbol.asyncDispose]: async () => {
      saveTour(null);
      await app[Symbol.asyncDispose]();
      environment[Symbol.dispose]();
    },
  };
}

it.each(["Skip", "Escape"])("stays away after %s, and says where it is", async (way) => {
  await page.viewport(1280, 800);
  await using _app = await open();
  openSampleTour({ step: "changes", chat: chat.id });
  await expect.element(card.getByText("See what changed")).toBeVisible();
  if (way === "Skip") await inCard("Skip").click();
  else await userEvent.keyboard("{Escape}");
  await expect.element(card).not.toBeInTheDocument();
  await expect.element(page.getByText("You find it again in Help.")).toBeVisible();
  tellTour("changes-shown");
  expect(readTour()).toMatchObject({ step: "changes", part: 0, isOpen: false });
});

it("shows Skip on every step", async () => {
  await page.viewport(1280, 800);
  await using _app = await open();
  for (const step of TOUR_STEPS.slice(0, -1)) {
    openSampleTour({ step, chat: chat.id, chats: [chat.id] });
    await expect.element(card.getByText(`${TOUR_STEPS.indexOf(step) + 1} of 3`)).toBeVisible();
    await expect.element(inCard("Skip")).toBeVisible();
  }
});

it("says that the sample cannot answer an own question, and leads to the agents", async () => {
  await page.viewport(1280, 800);
  const own = threadWithHistory(chat.id, 1, {
    instanceId: EXAMPLE_AGENT_INSTANCE_ID,
    model: "note",
  });
  await using _app = await open(undefined, [CODEX_PROVIDER], own);
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain("Your own questions need an agent."),
  );
  await page.getByRole("button", { name: "Connect an agent" }).first().click();
  await expect.element(page.getByRole("heading", { name: "Set up an agent" })).toBeVisible();
});

it.each([390, 1280])("asks for an agent first where none can work, at %i", async (width) => {
  await page.viewport(1280, 800);
  const off = { ...CODEX_PROVIDER, enabled: false, status: "disabled" };
  await using _app = await open(undefined, [off]);
  await page.getByRole("button", { name: "New chat" }).first().click();
  await expect.element(page.getByRole("heading", { name: /What should we build/u })).toBeVisible();
  await page.viewport(width, 800);
  await vi.waitFor(() =>
    expect(document.querySelector('[data-chat-composer-stack="true"]')?.textContent).toContain(
      "Connect an agent first",
    ),
  );
  const composer = document.querySelector<HTMLElement>('[data-chat-composer-stack="true"]')!;
  expect(composer.textContent).not.toContain("Computer disconnected");
  await expect
    .element(page.getByRole("button", { name: "Connect an agent first" }).last())
    .toBeDisabled();
  await userEvent.click(composer.querySelector('[contenteditable="true"]')!);
  await userEvent.keyboard("Hello{Enter}");
  const connect = page.getByRole("button", { name: "Connect an agent", exact: true });
  await expect.element(connect).toHaveFocus();
  await connect.click();
  await expect
    .element(page.getByText("Needs a ChatGPT account or an OpenAI API key."))
    .toBeVisible();
  expect(document.body.textContent).not.toMatch(/provider/i);
});

it("starts a new chat with the agent of the person, also from the chat of the example", async () => {
  await page.viewport(1280, 800);
  const models = [{ ...CODEX_PROVIDER.models[0]!, slug: "fix", name: "Example (fix a test)" }];
  const example = { ...CODEX_PROVIDER, instanceId: EXAMPLE_AGENT_INSTANCE_ID, models };
  const played = threadWithHistory(chat.id, 1, {
    instanceId: EXAMPLE_AGENT_INSTANCE_ID,
    model: "fix",
  });
  await using _app = await open(undefined, [example, CODEX_PROVIDER], played);
  const composer = () => document.querySelector('[data-chat-composer-stack="true"]')?.textContent;
  await vi.waitFor(() => expect(composer()).toContain("Example (fix a test)"));
  await page.getByRole("button", { name: "New chat" }).first().click();
  await expect.element(page.getByRole("heading", { name: /What should we build/u })).toBeVisible();
  await vi.waitFor(() => expect(composer()).toContain(CODEX_PROVIDER.models[0]!.name));
  expect(composer()).not.toContain("Example");
});

it("leads to a new project with an agent of the person, not the example", async () => {
  await page.viewport(1280, 800);
  const models = [{ ...CODEX_PROVIDER.models[0]!, slug: "note", name: "Example (use a note)" }];
  const example = { ...CODEX_PROVIDER, instanceId: EXAMPLE_AGENT_INSTANCE_ID, models };
  const played = threadWithHistory(chat.id, 1, {
    instanceId: EXAMPLE_AGENT_INSTANCE_ID,
    model: "note",
  });
  await using _app = await open(undefined, [example, CODEX_PROVIDER], played);
  openSampleTour({ step: "more", chat: chat.id, chats: [chat.id] });
  await inCard("New project").click();
  await expect.element(page.getByPlaceholder("Project name")).toBeVisible();
  const composer = () => document.querySelector('[data-chat-composer-stack="true"]')?.textContent;
  await vi.waitFor(() => expect(composer()).toContain("GPT-5.4"));
  expect(composer()).not.toContain("Example");
});

it.each([390, 778, 1024, 1280, 1920])("covers nothing it is about at %i", async (width) => {
  await page.viewport(width, 800);
  await using _app = await open();
  for (const [step, title] of [
    ["changes", "See what changed"],
    ["find", "Find anything"],
    ["more", "That is the short walkthrough"],
  ] as const) {
    openSampleTour({ step, chat: chat.id, chats: [chat.id] });
    await expect.element(card.getByText(title)).toBeVisible();
    await vi.waitFor(() => {
      const box = card.element().getBoundingClientRect();
      expect(Math.min(box.left, box.top)).toBeGreaterThanOrEqual(0);
      expect(box.right).toBeLessThanOrEqual(width);
      expect(box.bottom).toBeLessThanOrEqual(800);
      const composer = document.querySelector('[data-chat-composer-stack="true"]');
      expect(composer).not.toBeNull();
      const marked = document.querySelector("[data-tour-target]");
      for (const element of [composer, marked, ...document.querySelectorAll("h1")]) {
        const other = element?.getBoundingClientRect();
        if (other === undefined || other.width === 0) continue;
        expect(
          box.right <= other.left ||
            other.right <= box.left ||
            box.bottom <= other.top ||
            other.bottom <= box.top,
          element!.outerHTML.slice(0, 80),
        ).toBe(true);
      }
    });
  }
});

it("offers the sample once to a person who already uses Fox", async () => {
  await page.viewport(1280, 800);
  const offer = page.getByRole("button", { name: "New: try the sample project" });
  await using _app = await open();
  await expect.element(offer).toBeVisible();
  await page.getByRole("button", { name: "Dismiss", exact: true }).click();
  await expect.element(offer).not.toBeInTheDocument();
  expect(localStorage.getItem("fox:sample-tour-offered:v1")).toBe("true");
});

it("leads through the side menu of a phone to the search field", async () => {
  await page.viewport(390, 800);
  await using _app = await open("/");
  openSampleTour({ step: "find", chat: chat.id, chats: [chat.id] });
  await expect.element(card.getByText(/^Press this button to open the menu/u)).toBeVisible();
  const marked = () => document.querySelector<HTMLElement>("[data-tour-target]")?.dataset.tour;
  expect(marked()).toBe("side-menu");
  await page
    .getByRole("button", { name: /sidebar/i })
    .first()
    .click();
  await expect.element(card.getByText(/^Press "Search" and type/u)).toBeVisible();
  expect(marked()).toBe("search");
});

it("goes back a step, and on when something was searched", async () => {
  await page.viewport(1280, 800);
  await using _app = await open();
  openSampleTour({ step: "find", chat: chat.id, chats: [chat.id] });
  await inCard("Back").click();
  await expect.element(card.getByText("See what changed")).toBeVisible();
  await inCard("Next").click();
  await page.getByRole("combobox", { name: "Search chats" }).fill("text size");
  const hidden = () =>
    getComputedStyle(document.querySelector('section[aria-label="Walkthrough"]')!).visibility;
  await expect.poll(hidden).toBe("hidden");
  await userEvent.tab();
  await expect.element(card.getByText("That is the short walkthrough")).toBeVisible();
});

it("opens the sample with one press, and offers no other start on the way", async () => {
  await page.viewport(1280, 800);
  const off = { ...CODEX_PROVIDER, enabled: false, status: "disabled" };
  const models = [{ ...CODEX_PROVIDER.models[0]!, slug: "fix", name: "Example (fix a test)" }];
  const example = { ...CODEX_PROVIDER, instanceId: EXAMPLE_AGENT_INSTANCE_ID, models };
  await using _app = await open("/welcome", [off, example]);
  let answer = () => {};
  const made = new Promise<void>((resolve) => (answer = resolve));
  using _create = answerRpc(WS_METHODS.sampleCreate, () =>
    Effect.promise(() => made).pipe(
      Effect.as({ projectId: PROJECT_ID, workspaceRoot: "/sample", hasGit: true }),
    ),
  );
  const seen: string[] = [];
  const observer = new MutationObserver(() => seen.push(document.body.textContent ?? ""));
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByRole("button", { name: "Try a sample first, no account needed" }).click();
  await expect.element(page.getByRole("button", { name: "Preparing the sample…" })).toBeVisible();
  answer();
  await expect.element(card.getByText("Ask an agent")).toBeVisible();
  observer.disconnect();
  expect(seen.filter((text) => text.includes("Start a project"))).toEqual([]);
});

/** The chat after its run, with what the server recorded of the files. */
const withChanges = (paths: ReadonlyArray<string>) => ({
  ...chat,
  projection: {
    checkpoints: [
      {
        id: CheckpointId.make("sample-checkpoint"),
        threadId: chat.id,
        scopeId: CheckpointScopeId.make("sample-scope"),
        runId: chat.runs[0]!.id,
        nodeId: NodeId.make("sample-node"),
        parentCheckpointId: null,
        ordinalWithinScope: 1,
        appRunOrdinal: 1,
        ref: CheckpointRef.make("sample-ref"),
        status: "ready" as const,
        files: paths.map((path) => ({ path, kind: "modified", additions: 1, deletions: 1 })),
        capturedAt: DateTime.makeUnsafe("2026-03-17T19:12:28.000Z"),
      },
    ],
  },
});
const changedNothing = card.getByText(/^This chat changed no file/u);

it.each([true, false])("says so when a run changed nothing, example %s", async (example) => {
  await page.viewport(1280, 800);
  await using _app = await open(undefined, undefined, withChanges([]));
  openSampleTour({ step: "changes", chat: chat.id, chats: [chat.id], example });
  await expect.element(changedNothing).toBeVisible();
  await expect.element(inCard(example ? "Start again" : "Play an example instead")).toBeVisible();
});

it.each([true, false])("waits for the end of the run, example %s", async (example) => {
  await page.viewport(1280, 800);
  const working = {
    ...chat,
    runs: chat.runs.map((run) => ({ ...run, status: "running" as const, completedAt: null })),
    shell: { status: "running" as const, activeRunId: chat.runs[0]!.id },
  };
  await using _app = await open(undefined, undefined, working);
  openSampleTour({ step: "changes", chat: chat.id, chats: [chat.id], example });
  await expect.element(card.getByText("Working…")).toBeVisible();
  const seen: string[] = [];
  const observer = new MutationObserver(() => seen.push(document.body.textContent ?? ""));
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  publishLaunchedThread(withChanges(["src/totals.js"]));
  await expect.element(card.getByText("See what changed")).toBeVisible();
  await expect.element(card.getByText(/^The agent is done/u)).toBeVisible();
  observer.disconnect();
  expect(seen.filter((text) => text.includes("This chat changed no file"))).toEqual([]);
});

it.each(["command", "user_input"] as const)("says that the agent waits for a %s", async (kind) => {
  await page.viewport(1280, 800);
  const waiting = {
    ...chat,
    runs: chat.runs.map((run) => ({ ...run, status: "waiting" as const, completedAt: null })),
    shell: {
      status: "waiting" as const,
      activeRunId: chat.runs[0]!.id,
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("ask"),
        kind,
        createdAt: DateTime.makeUnsafe("2026-03-17T19:12:28.000Z"),
      },
    },
  };
  await using _app = await open(undefined, undefined, waiting);
  openSampleTour({ step: "changes", chat: chat.id, chats: [chat.id], example: false });
  await expect.element(card.getByText("The agent waits for you")).toBeVisible();
  await expect.element(card.getByText("Working…")).not.toBeInTheDocument();
  // The chat with the question is not dimmed, and no other control is marked.
  await expect.poll(() => document.querySelector("[data-tour-spot]")).toBeNull();
});

it("puts the error back before the walk when a card had it fixed", async () => {
  await page.viewport(1280, 800);
  const asked: unknown[] = [];
  using _create = answerRpc(WS_METHODS.sampleCreate, (input) => {
    asked.push(input);
    return Effect.succeed({
      projectId: PROJECT_ID,
      workspaceRoot: "/sample",
      hasGit: true,
      isFixed: asked.length === 1,
    });
  });
  await using _app = await open("/walkthrough");
  await page.getByRole("button", { name: "Show the short walkthrough" }).click();
  await page.getByRole("button", { name: "Start again" }).click();
  await expect.element(card.getByText("Ask an agent")).toBeVisible();
  expect(asked.at(-1)).toMatchObject({ putErrorBack: true });
});

it("leads to what the Terminal style has in place of the arrow and the search", async () => {
  await page.viewport(1280, 800);
  await using _app = await open(undefined, undefined, undefined, "terminal");
  openSampleTour({ step: "find", chat: chat.id });
  await expect.element(card.getByText(/^Press this button to open the menu/u)).toBeVisible();
  expect(document.querySelector("[data-tour-target]")!.textContent).toMatch(/chats$/iu);
  expect(getComputedStyle(document.querySelector("[data-tour-spot]")!).boxShadow).not.toBe("none");
  await page.getByRole("button", { name: "Chats", exact: true }).first().click();
  await expect.element(card.getByText(/^Press "Search" and type/u)).toBeVisible();
  saveTour(null);
  await page.getByRole("button", { name: "New chat", exact: true }).first().click();
  await expect.element(page.getByRole("heading", { name: /What should we build/u })).toBeVisible();
  await userEvent.click(document.querySelector('[contenteditable="true"]')!);
  await userEvent.keyboard("Hello");
  openSampleTour({ step: "ask", chats: [chat.id] });
  await expect.element(card.getByText(/press Enter to send the message/u)).toBeVisible();
});
