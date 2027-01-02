import {
  AGENTS_ENDED_SUMMARIES,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { setLocale } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/components/ChatView";
import "@fontsource-variable/inter";
import "~/index.css";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { previewThemePalette } from "~/themePalette";
import {
  ENVIRONMENT_ID,
  type FakeDriver,
  type FakeThread,
  installFakeEnvironment,
  threadWithHistory,
} from "../../../test/fakeEnvironment";
import { openApp } from "../../../test/openApp";
import { act } from "../../../test/render";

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

const pictures = import.meta.env.VITE_AGENTS_ENDED_PICTURES as string | undefined;
const workers = ["Speed", "Cost"].map((title) => ({
  ...threadWithHistory(title.toLowerCase(), 1),
  title,
}));

/** The second turn is the one that Fox starts with the results. */
function commander(name: string): FakeThread {
  const chat = threadWithHistory(name, 2);
  const items = chat.items.map((item, index): OrchestrationV2TurnItem => {
    if (index === 0 && item.type === "user_message")
      return { ...item, text: "Let two agents compare the two libraries." };
    if (index === 1 && item.type === "assistant_message")
      return { ...item, text: "Two agents are at work. I tell you when they are done." };
    if (index === 3 && item.type === "assistant_message")
      return { ...item, text: "Take the first library. It is faster and costs the same." };
    if (index !== 2 || item.type !== "user_message") return item;
    return {
      ...item,
      type: "notification",
      source: { kind: "system" },
      outcome: "completed",
      summary: AGENTS_ENDED_SUMMARIES.two,
      detail:
        "Speed\n\nThe first library is **twice as fast**.\n\n- start: 20 ms\n- load: 5 ms\n\nCost\n\nBoth are free.",
      threads: workers.map(({ id, title }) => ({ threadId: id, title })),
    };
  });
  return { ...chat, title: "Commander", items };
}

async function shoot(name: string) {
  if (!pictures) return;
  await document.fonts.ready;
  for (const mode of ["light", "dark"] as const) {
    previewThemePalette("fox", mode);
    await page.screenshot({
      path: `${pictures}/${name}-${mode}.png`,
      animations: "disabled",
      scale: "css",
    } as never);
  }
}

const isCut = (element: Element) => element.scrollWidth > element.clientWidth;

it.each([390, 778, 1280])("finished agents are one quiet line at a width of %i", async (width) => {
  await page.viewport(width, 800);
  const chat = commander(`commander-${width}`);
  using _environment = installFakeEnvironment([chat, ...workers], { plans: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${chat.id}`, () => {
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
  });
  const line = page.getByText("Both agents have finished", { exact: true });
  await expect.element(line).toBeVisible();
  await expect.element(page.getByText(/Take the first library/)).toBeVisible();
  expect(document.querySelectorAll('[data-message-role="user"]')).toHaveLength(1);
  expect(isCut(line.element())).toBe(false);
  await shoot(`closed-${width}`);
  await line.click();
  await expect.element(page.getByText(/twice as fast/)).toBeVisible();
  await shoot(`open-${width}`);
  await act(() => setLocale("de"));
  await expect.element(page.getByText("Beide Agenten sind fertig", { exact: true })).toBeVisible();
});
