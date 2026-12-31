/// <reference lib="dom" />
import { expect } from "e2e";

import { relayLinkFor, withoutLocalServer } from "./relay-browser.ts";
import { test, WEB } from "./t3.ts";

const RED_PIXEL =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAAD0lEQVR4AQEEAPv/AP8AAAMBAQCNHeWCAAAAAElFTkSuQmCC";

/** Pictures of the chat that arrived over the relay. */
const shownPictures = () =>
  [...document.images].filter(
    ({ src, naturalWidth }) => src.includes(".fox-link.invalid/api/assets/") && naturalWidth > 0,
  ).length;

/** The browser's tabs by who holds the connection. Each also holds a lock of its own. */
const relayLines = async () => {
  const { held = [], pending = [] } = await navigator.locks.query();
  const shared = (locks: ReadonlyArray<LockInfo>) =>
    locks.filter(({ name }) => /^fox-link \S+$/.test(name ?? "")).length;
  return { connected: shared(held), waiting: shared(pending) };
};

test(
  "A phone in another network opens a chat through the relay and answers in it",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const project = await t3.project("travel");
    const thread = await t3.thread({ project, title: "Trip notes", messages: ["List the stops"] });
    const relay = await relayLinkFor(app.baseUrl ?? "", thread.threadId);
    try {
      await browser.setViewport({ width: 390, height: 844 });
      const direct = await withoutLocalServer(browser, relay.link);
      await browser.goto(relay.link);
      const tap = async (name: string) => {
        const button = screen.getByRole("button", name);
        await expect(button).toBeVisible({ timeout: 180_000 });
        await button.tap();
      };
      await tap("Connect");
      await expect.poll(() => browser.url()).not.toContain("secret");
      await expect(screen.getByRole("button", "Continue")).toBeVisible({ timeout: 180_000 });
      await app.screenshot("computer-named");
      await tap("Continue");
      await tap("Open app");
      await tap("Continue here");
      await expect(screen.getByText("List the stops").first()).toBeVisible({ timeout: 180_000 });
      await tap("Expand composer");
      const composer = screen.getByTestId("composer-editor");
      await composer.fill("Add one more stop");
      await tap("Submit message");
      await expect(screen.getByText("Add one more stop").first()).toBeVisible({ timeout: 180_000 });

      await browser.reload();
      await expect(screen.getByText("Add one more stop").first()).toBeVisible({ timeout: 180_000 });

      const pasted = await browser.evaluate((payload: string) => {
        const bytes = Uint8Array.from(atob(payload), (char) => char.charCodeAt(0));
        const clipboardData = new DataTransfer();
        clipboardData.items.add(new File([bytes], "image.png", { type: "image/png" }));
        return document
          .querySelector('[contenteditable="true"]')!
          .dispatchEvent(
            new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
          );
      }, RED_PIXEL);
      expect(pasted).toBe(false);
      await expect(screen.getByRole("button", "Preview image.png")).toBeVisible({
        timeout: 180_000,
      });
      await tap("Send message");
      await expect.poll(() => browser.evaluate(shownPictures), { timeout: 180_000 }).toBe(1);

      // A second tab of the same browser. Both must stay connected over one connection.
      await browser.evaluate(() => {
        Object.assign(window, { second: window.open(window.location.href) });
        return true;
      });
      const inSecond = (text: string) =>
        browser.evaluate(
          (wanted: string) =>
            (window as unknown as { second: Window }).second.document.body?.innerText.includes(
              wanted,
            ) ?? false,
          text,
        );
      await expect.poll(() => inSecond("Add one more stop"), { timeout: 180_000 }).toBe(true);
      await expect
        .poll(() => browser.evaluate(relayLines), { timeout: 180_000 })
        .toEqual({ connected: 1, waiting: 1 });
      await app.screenshot("picture-over-the-relay");
      await tap("Expand composer");
      await composer.fill("And one by the sea");
      await tap("Submit message");
      await expect.poll(() => inSecond("And one by the sea"), { timeout: 180_000 }).toBe(true);

      // The tab with the connection closes, and the other one takes over.
      await browser.reload();
      await expect(screen.getByText("And one by the sea").first()).toBeVisible({
        timeout: 180_000,
      });
      await expect
        .poll(() => browser.evaluate(relayLines), { timeout: 180_000 })
        .toEqual({ connected: 1, waiting: 1 });
      expect(direct).toEqual([]);
    } finally {
      await relay.stop();
    }
  },
);
