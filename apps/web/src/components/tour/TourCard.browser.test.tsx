import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/components/ChatView";
import "~/index.css";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import {
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  type FakeDriver,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
} from "../../../test/fakeEnvironment";
import { openApp } from "../../../test/openApp";
import { openSampleTour } from "../../../test/sampleTour";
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
const card = page.getByRole("region", { name: "Sample project tour" });
const inCard = (name: string) => card.getByRole("button", { name, exact: true });

async function open(path = `/${ENVIRONMENT_ID}/${chat.id}`, providers = [CODEX_PROVIDER]) {
  const environment = installFakeEnvironment([chat], { providers, sampleProject: true });
  const app = await openApp(path, () =>
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      windowLayout: "tabs",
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

it("goes on when the person did the step, and stays away after End", async () => {
  await page.viewport(1280, 800);
  await using _app = await open();
  openSampleTour({ step: "detail", chat: chat.id });
  await expect.element(card.getByText("See what it does")).toBeVisible();
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    windowLayout: "tabs",
    chatDetail: "everything",
  });
  await expect.element(card.getByText("Look at the change")).toBeVisible();
  await inCard("End").click();
  await expect.element(card).not.toBeInTheDocument();
  tellTour("changes-shown");
  expect(readTour()).toMatchObject({ step: "changes", part: 0, isOpen: false });
});

it.each([
  ["one agent", [CODEX_PROVIDER], "Add an agent"],
  ["two agents", [CODEX_PROVIDER, CLAUDE_PROVIDER], "Choose agents"],
])("offers what is possible with %s", async (_name, providers, action) => {
  await using _app = await open(undefined, providers);
  openSampleTour({ step: "two", chat: chat.id, chats: [chat.id] });
  await expect.element(inCard(action)).toBeVisible();
});

it.each([390, 778, 1280])("leaves the marked control free at %i", async (width) => {
  await page.viewport(width, 800);
  await using _app = await open();
  openSampleTour({ step: "beside", chat: chat.id });
  await expect.element(card.getByText("A terminal beside the chat")).toBeVisible();
  await vi.waitFor(() => {
    const target = document.querySelector("[data-tour-target]")!.getBoundingClientRect();
    const box = card.element().getBoundingClientRect();
    expect(target.width).toBeGreaterThan(0);
    expect(
      box.right <= target.left ||
        target.right <= box.left ||
        box.bottom <= target.top ||
        target.bottom <= box.top,
    ).toBe(true);
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.right).toBeLessThanOrEqual(width);
  });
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
