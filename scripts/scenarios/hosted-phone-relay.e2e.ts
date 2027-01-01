/// <reference lib="dom" />
import { expect } from "e2e";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { startLocalWrangler } from "../../infra/fox-link/testkit/wranglerLocal.ts";
import { T3_HOME } from "../e2e.config.ts";
import { browserLinkFor, configureRelay, removeBrowser } from "./relay-browser.ts";
import { makeState, runPromise, test, WEB } from "./t3.ts";

test(
  "The hosted phone page pairs, chats and recovers through Fox Link",
  WEB,
  async ({ app, browser, screen, t3 }) => {
    const hostOrigin = app.baseUrl ?? "";
    const pageOrigin = process.env.T3_SCENARIO_LINK_PAGE_URL;
    if (!pageOrigin) throw new Error("Set T3_SCENARIO_LINK_PAGE_URL to the local static page.");
    const relayPort = Number(process.env.T3_SCENARIO_LINK_RELAY_PORT ?? 18887);
    await using relay = await startLocalWrangler({}, relayPort);

    const project = await t3.project("travel");
    const thread = await t3.thread({ project, title: "Trip notes", messages: ["List the stops"] });
    await configureRelay(hostOrigin, { on: true, address: relay.url });
    const label = "Hosted phone";
    const offer = await browserLinkFor(hostOrigin, thread.threadId, label);
    if (offer.link === null) throw new Error(`The host offered no page: ${offer.why}`);
    expect(new URL(offer.link).origin).toBe(pageOrigin);
    expect(pageOrigin).not.toBe(new URL(hostOrigin).origin);

    const unexpected: string[] = [];
    await browser.route(/^https?:\/\//, async (route) => {
      const { origin, pathname } = new URL(route.request.url);
      if (
        (origin === pageOrigin && !/^\/(?:api|oauth|ws|\.well-known)(?:\/|$)/.test(pathname)) ||
        origin === relay.url
      ) {
        await route.continue();
      } else {
        unexpected.push(origin + pathname);
        await route.abort();
      }
    });

    await browser.addInitScript((origin: string) => {
      if (location.origin === origin) {
        localStorage.setItem("t3code:theme-appearance-mode", "system");
      }
    }, pageOrigin);
    await browser.setViewport({ width: 390, height: 844 });
    await browser.emulateMedia({ colorScheme: "light" });
    await browser.goto(offer.link);
    const tap = async (name: string) => {
      const button = screen.getByRole("button", name);
      await expect(button).toBeVisible({ timeout: 180_000 });
      await button.tap();
    };
    const capture = async (name: string) => {
      await app.screenshot(`${name}-light`);
      await browser.emulateMedia({ colorScheme: "dark" });
      await expect
        .poll(() => browser.evaluate(() => document.documentElement.classList.contains("dark")))
        .toBe(true);
      await app.screenshot(`${name}-dark`);
      await browser.setViewport({ width: 320, height: 568 });
      await app.screenshot(`${name}-small`);
      await browser.setViewport({ width: 390, height: 844 });
      await browser.emulateMedia({ colorScheme: "light" });
      await expect
        .poll(() => browser.evaluate(() => document.documentElement.classList.contains("dark")))
        .toBe(false);
    };

    await expect(screen.getByRole("button", "Connect")).toBeVisible({ timeout: 180_000 });
    expect(new URL(await browser.url()).hash).toBe("");
    const resources = () =>
      performance.getEntriesByType("resource").reduce(
        (totals, entry) => {
          const { name, encodedBodySize, decodedBodySize } = entry as PerformanceResourceTiming;
          if (new URL(name).origin !== location.origin) return totals;
          return {
            files: totals.files + 1,
            encoded: totals.encoded + encodedBodySize,
            decoded: totals.decoded + decodedBodySize,
          };
        },
        { files: 0, encoded: 0, decoded: 0 },
      );
    await runPromise(Console.log("Phone pairing assets", await browser.evaluate(resources)));
    await capture("pair");
    await tap("Connect");
    await expect(screen.getByRole("button", "Continue", { exact: true })).toBeVisible({
      timeout: 180_000,
    });
    await capture("confirm");
    await tap("Continue");
    await expect(screen.getByRole("button", "Open chat")).toBeVisible({ timeout: 180_000 });
    await capture("paired");
    await tap("Open chat");

    const prompt = screen.getByText("List the stops").first();
    await expect(prompt).toBeVisible({ timeout: 180_000 });
    expect(await browser.evaluate(() => document.cookie)).toBe("");
    await expect
      .poll(() => browser.evaluate(() => navigator.serviceWorker.controller?.scriptURL ?? ""), {
        timeout: 30_000,
      })
      .toContain("/sw-relay.js");
    await runPromise(Console.log("Phone chat assets", await browser.evaluate(resources)));
    await capture("chat");

    await tap("Expand composer");
    await screen.getByTestId("composer-editor").fill("Add one more stop");
    await tap("Submit message");
    const reply = screen.getByText("Add one more stop").first();
    await expect(reply).toBeVisible({ timeout: 180_000 });
    await browser.reload();
    await expect(reply).toBeVisible({ timeout: 180_000 });
    await runPromise(
      Effect.flatMap(FileSystem.FileSystem, (fs) =>
        fs.writeFileString(`${T3_HOME}/reconnect-restart`, "restart"),
      ),
    );
    const reconnecting = screen.getByText("Reconnecting", { exact: true });
    await expect(reconnecting).toBeVisible({ timeout: 60_000 });
    await expect(reconnecting).not.toBeVisible({ timeout: 180_000 });
    const fresh = "Check the train times";
    await runPromise(makeState(T3_HOME).cli(["thread", "send", thread.threadId, fresh, "--wait"]));
    await expect(screen.getByText(fresh).first()).toBeVisible({ timeout: 180_000 });

    expect(await removeBrowser(hostOrigin, label)).toBe(true);
    await browser.reload();
    await expect(reconnecting).toBeVisible({ timeout: 180_000 });
    await expect(screen.getByRole("button", "Try now")).toBeVisible();
    await capture("removed");
    expect(unexpected).toEqual([]);
  },
);
