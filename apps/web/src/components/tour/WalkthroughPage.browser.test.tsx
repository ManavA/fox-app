import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/components/ChatView";
import "~/index.css";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import {
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  type FakeDriver,
  installFakeEnvironment,
  PROJECT_ID,
  threadWithHistory,
} from "../../../test/fakeEnvironment";
import { openApp } from "../../../test/openApp";
import { searchableSettingPlace } from "../settings/settingsSearch";
import { type FeaturePlace, FEATURES } from "./features";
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
const card = page.getByRole("region", { name: "Walkthrough" });

async function open(path: string) {
  const environment = installFakeEnvironment([chat], {
    providers: [CODEX_PROVIDER],
    sampleProject: true,
  });
  const app = await openApp(path, () =>
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      windowLayout: "tabs",
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    }),
  );
  return {
    router: app.router,
    [Symbol.asyncDispose]: async () => {
      localStorage.removeItem("fox:walkthrough:v1");
      await app[Symbol.asyncDispose]();
      environment[Symbol.dispose]();
    },
  };
}

const show = (id: string, step: number) =>
  showFeature({
    id,
    step,
    environmentId: ENVIRONMENT_ID,
    projectId: PROJECT_ID,
    chats: [],
    draft: null,
    planId: null,
  });

/** The address of a place that needs no answer, message or plan of the sample. */
const addressOf = (place: FeaturePlace) =>
  place.kind === "setting"
    ? searchableSettingPlace(place.id)
    : place.kind === "page"
      ? { to: place.to }
      : place.kind === "chat"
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
  await vi.waitFor(() => expect(item("commander")?.textContent).toContain("New"));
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
