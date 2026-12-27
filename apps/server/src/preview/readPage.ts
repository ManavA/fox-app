import type { PageReading } from "@t3tools/contracts/workflow";
import type { Page } from "playwright-core";

import { rawAsset } from "../rawAsset.ts";
import { waitUntilReadable, watchRequests } from "./ServerBrowserPage.ts";

const FACTS_SCRIPT = rawAsset("preview/pageFacts.raw.js");
/** How long an app may take to draw the part after the page can be read. */
const PART_WAIT_MS = 5_000;

interface Facts {
  readonly title: string;
  readonly text: string;
  readonly found: boolean;
  readonly password: boolean;
  readonly challenge: boolean;
}

export interface PageRequest {
  readonly url: string;
  /** A CSS selector. The first match is read. */
  readonly part?: string | undefined;
  readonly timeoutMs: number;
}

const firstLine = (cause: unknown) =>
  (cause instanceof Error ? cause.message : String(cause)).split("\n")[0]!;

/** Reads `page` as a visitor without an account sees it. It presses and fills in nothing. */
export const readPage = async (page: Page, request: PageRequest): Promise<PageReading> => {
  const requests = watchRequests(page);
  const nothing = { url: request.url, title: "", text: "" };
  try {
    const response = await page.goto(request.url, {
      waitUntil: "domcontentloaded",
      timeout: request.timeoutMs,
    });
    await waitUntilReadable(page, requests, request.timeoutMs);
    if (request.part !== undefined) {
      await page
        .waitForSelector(`css=${request.part}`, { state: "attached", timeout: PART_WAIT_MS })
        .catch(() => undefined);
    }
    const facts = (await page.evaluate(
      `(${FACTS_SCRIPT})(${JSON.stringify(request.part ?? null)})`,
    )) as Facts;
    const status = response?.status() ?? 200;
    const read = { url: page.url(), title: facts.title, text: facts.found ? facts.text : "" };
    // A sign-in form or a captcha also stands on pages that show everything.
    const hidden = request.part !== undefined && !facts.found;
    const moved = new URL(page.url()).pathname !== new URL(request.url).pathname;
    if (status === 404 || status === 410) return { ...read, state: "gone" };
    if (facts.challenge && (status >= 400 || hidden || facts.text.length < 600)) {
      return { ...read, state: "robot-check" };
    }
    if (
      status === 401 ||
      (facts.password && (hidden || (request.part === undefined && moved) || status === 403))
    ) {
      return { ...read, state: "sign-in" };
    }
    if (status >= 400) {
      return { ...read, state: "unreachable", detail: `The site answered ${status}.` };
    }
    return { ...read, state: hidden ? "no-part" : "ok" };
  } catch (cause) {
    return { ...nothing, state: "unreachable", detail: firstLine(cause) };
  } finally {
    requests.stop();
  }
};
