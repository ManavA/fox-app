import { RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

// Loaded here so that the first transform of the lazy route stays out of the test's time.
import "~/components/ChatView";
import "~/index.css";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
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

const asking = (name: string): FakeThread => ({
  ...threadWithHistory(name, 1),
  title: name,
  shell: {
    status: "waiting",
    pendingRuntimeRequest: {
      id: RuntimeRequestId.make(`request-${name}`),
      kind: "command",
      createdAt: DateTime.makeUnsafe("2026-03-17T20:01:00.000Z"),
      summary: "npm test",
    },
  },
});

const overlaps = (a: Element, b: Element) => {
  const [first, second] = [a.getBoundingClientRect(), b.getBoundingClientRect()];
  return (
    first.left < second.right &&
    second.left < first.right &&
    first.top < second.bottom &&
    second.top < first.bottom
  );
};

it.each([320, 390, 430])("keeps the sidebar button off the waiting chats at %s", async (width) => {
  await page.viewport(width, 844);
  const shown = threadWithHistory("shown-chat", 1);
  using _environment = installFakeEnvironment([shown, asking("Harbour"), asking("Map")]);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${shown.id}`);
  const waiting = page.getByRole("button", { name: /2 need you/ });
  const toggle = page.getByRole("button", { name: /^Toggle main sidebar/ });
  await expect.element(waiting).toBeVisible();
  expect(overlaps(toggle.element(), waiting.element())).toBe(false);

  await toggle.click();
  const list = page.getByRole("dialog");
  await expect.element(list.getByText("Needs you", { exact: true })).toBeVisible();
  await expect.element(list.getByRole("button", { name: "Toggle main sidebar" })).toBeVisible();
  const button = list.getByRole("button", { name: "Toggle main sidebar" }).element();
  const row = list.getByText("Needs you", { exact: true }).element().closest("li")!;
  expect(overlaps(button, row)).toBe(false);
  expect(button.getBoundingClientRect().top).toBeGreaterThanOrEqual(0);
});
