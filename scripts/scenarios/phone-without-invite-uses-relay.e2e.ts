import { expect } from "e2e";

import { startLocalWrangler } from "../../infra/fox-link/testkit/wranglerLocal.ts";
import {
  browserLinkFor,
  configureRelay,
  removeBrowser,
  withoutLocalServer,
} from "./relay-browser.ts";
import { test, WEB } from "./t3.ts";

test(
  "A fresh computer lets a phone in through the relay without an invite",
  WEB,
  async ({ app, browser, screen, t3 }) => {
    await using relay = await startLocalWrangler();
    const origin = app.baseUrl ?? "";
    const project = await t3.project("travel");
    const thread = await t3.thread({ project, title: "Trip notes", messages: ["List the stops"] });
    await configureRelay(origin, { address: relay.url });
    await t3.open("/settings/connections");
    const reach = screen.getByRole("switch", "Reach my computers from anywhere");
    await expect(reach).not.toBeChecked({ timeout: 180_000 });
    await reach.click();
    await expect(reach).toBeChecked();

    const label = "Relay scenario phone";
    const offer = await browserLinkFor(origin, thread.threadId, label);
    expect(offer.link !== null, `The relay refused the computer: ${offer.why ?? "unknown"}`).toBe(
      true,
    );
    if (offer.link === null) return;

    await browser.setViewport({ width: 390, height: 844 });
    const direct = await withoutLocalServer(browser, offer.link);
    await browser.goto(offer.link);
    for (const name of ["Connect", "Continue", "Open app", "Continue here"]) {
      const button = screen.getByRole("button", name);
      await expect(button).toBeVisible({ timeout: 180_000 });
      await button.tap();
    }
    const message = screen.getByText("List the stops").first();
    await expect(message).toBeVisible({ timeout: 180_000 });
    await browser.reload();
    await expect(message).toBeVisible({ timeout: 180_000 });
    expect(await removeBrowser(origin, label)).toBe(true);
    await browser.reload();
    // A revoked browser may still display its cached chat while it tries to reconnect.
    await expect(screen.getByText("Reconnecting", { exact: true })).toBeVisible({
      timeout: 180_000,
    });
    await expect(screen.getByRole("button", "Try now")).toBeVisible();
    expect(direct).toEqual([]);
  },
);
