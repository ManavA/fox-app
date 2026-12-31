/// <reference lib="dom" />
import { expect } from "e2e";

import { relayLinkFor, withoutLocalServer } from "./relay-browser.ts";
import { test, WEB } from "./t3.ts";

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
      await screen.getByRole("button", "Connect").tap();
      await screen.getByRole("button", "Open app").tap();
      await screen.getByRole("button", "Continue here").tap();
      await expect(screen.getByText("List the stops").first()).toBeVisible({ timeout: 60_000 });
      await screen.getByRole("button", "Expand composer").tap();
      const composer = screen.getByTestId("composer-editor");
      await composer.fill("Add one more stop");
      await screen.getByRole("button", "Submit message").tap();
      await expect(screen.getByText("Add one more stop").first()).toBeVisible();

      await browser.reload();
      await expect(screen.getByText("Add one more stop").first()).toBeVisible({ timeout: 60_000 });
      expect(direct).toEqual([]);
    } finally {
      await relay.stop();
    }
  },
);
