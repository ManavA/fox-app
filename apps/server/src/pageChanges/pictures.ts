import type { BrowserContext, Page } from "playwright-core";

import { rawAsset } from "../rawAsset.ts";

const COMPARE_SCRIPT = rawAsset("pageChanges/compare.raw.js");
const ELEMENT_SCRIPT = rawAsset("pageChanges/elementAt.raw.js");
const STEADY_SCRIPT = rawAsset("pageChanges/steady.raw.js");

const callInPage = (script: string, name: string, argument: unknown) =>
  `${script}\nglobalThis.${name}(${JSON.stringify(argument)})`;

const LOAD_TIMEOUT_MS = 15_000;
const NETWORK_QUIET_MS = 3_000;
const TIMER_ROUNDS = 2;
const TIMER_ROUND_MS = 1_000;
const MOVING_MARGIN = 8;
const SCREENSHOT_TIMEOUT_MS = 10_000;
const MAX_PAGE_HEIGHT = 6_000;
/** Above this share of the page, masking what moves would hide the page itself. */
const MAX_MOVING_SHARE = 0.35;

export interface PageRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PageRegion {
  /** Null where the area exists on one side only. */
  readonly before: PageRect | null;
  readonly after: PageRect | null;
}

export interface PageElement {
  readonly selector: string;
  readonly tagName: string;
  readonly html: string;
  readonly text: string;
}

export interface PagePicture {
  readonly png: Buffer;
  readonly width: number;
  readonly height: number;
  readonly title: string;
  /** What changed between two loads of the same page. */
  readonly moving: ReadonlyArray<PageRect>;
  readonly steady: boolean;
}

export type PageShot =
  | ({ readonly state: "taken" } & PagePicture)
  | { readonly state: "absent"; readonly status: number }
  | { readonly state: "failed"; readonly reason: string };

export interface PageView {
  readonly url: string;
  readonly width: number;
  readonly scheme: "light" | "dark";
}

interface CompareInput {
  readonly before: string;
  readonly after: string;
  readonly beforeMask: ReadonlyArray<PageRect>;
  readonly afterMask: ReadonlyArray<PageRect>;
  readonly scale: number;
}

const pngSize = (png: Buffer) => ({ width: png.readUInt32BE(16), height: png.readUInt32BE(20) });

/** The comparison runs in a blank page, so decoding never holds the server's own thread. */
export async function comparePictures(
  blank: Page,
  input: {
    readonly before: Pick<PagePicture, "png" | "moving">;
    readonly after: Pick<PagePicture, "png" | "moving">;
    readonly scale: number;
  },
): Promise<ReadonlyArray<PageRegion>> {
  if (input.before.png.equals(input.after.png)) return [];
  const argument: CompareInput = {
    before: input.before.png.toString("base64"),
    after: input.after.png.toString("base64"),
    beforeMask: input.before.moving,
    afterMask: input.after.moving,
    scale: input.scale,
  };
  return await blank.evaluate<ReadonlyArray<PageRegion>>(
    callInPage(COMPARE_SCRIPT, "__comparePictures", argument),
  );
}

/** One page held open per width, so an element can be looked up after the comparison. */
export class PageCamera {
  private readonly page: Page;
  private readonly blank: Page;
  readonly scale: number;

  private constructor(page: Page, blank: Page, scale: number) {
    this.page = page;
    this.blank = blank;
    this.scale = scale;
  }

  static async open(context: BrowserContext, options: { scale: number; clock: number }) {
    await context.addInitScript(STEADY_SCRIPT);
    const blank = await context.newPage();
    const page = await context.newPage();
    page.on("dialog", (dialog) => void dialog.dismiss().catch(() => undefined));
    // Timers stand still and run only in load(), so counters show the same number every time.
    await page.clock.install({ time: options.clock - 1_000 });
    await page.clock.pauseAt(options.clock);
    return new PageCamera(page, blank, options.scale);
  }

  compare(before: PagePicture, after: PagePicture) {
    return comparePictures(this.blank, { before, after, scale: this.scale });
  }

  /** Reads the page of the last picture. */
  async elementAt(rect: PageRect): Promise<PageElement | null> {
    return await this.page
      .evaluate<PageElement | null>(callInPage(ELEMENT_SCRIPT, "__pageElementAt", rect))
      .catch(() => null);
  }

  /** Whether the page follows the light or dark setting. A stylesheet it may not read counts as yes. */
  async usesScheme(url: string) {
    try {
      await this.load(url);
      return await this.page.evaluate<boolean>("globalThis.__pageUsesScheme?.() ?? true");
    } catch {
      return false;
    }
  }

  private async load(url: string) {
    const response = await this.page.goto(url, { waitUntil: "load", timeout: LOAD_TIMEOUT_MS });
    for (let round = 0; round < TIMER_ROUNDS; round++) {
      await this.page
        .waitForLoadState("networkidle", { timeout: NETWORK_QUIET_MS })
        .catch(() => undefined);
      await this.page.clock.runFor(TIMER_ROUND_MS);
    }
    await Promise.race([
      this.page.evaluate("globalThis.__pageSettled?.()"),
      this.page.waitForTimeout(NETWORK_QUIET_MS),
    ]);
    return response?.status() ?? 200;
  }

  private async shoot(width: number) {
    const height = await this.page.evaluate<number>("document.documentElement.scrollHeight");
    return await this.page.screenshot({
      fullPage: true,
      animations: "disabled",
      caret: "hide",
      scale: "device",
      timeout: SCREENSHOT_TIMEOUT_MS,
      ...(height > MAX_PAGE_HEIGHT ? { clip: { x: 0, y: 0, width, height: MAX_PAGE_HEIGHT } } : {}),
    });
  }

  async take(view: PageView): Promise<PageShot> {
    try {
      await this.page.setViewportSize({
        width: view.width,
        height: view.width < 600 ? 844 : 800,
      });
      await this.page.emulateMedia({ colorScheme: view.scheme, reducedMotion: "reduce" });
      const status = await this.load(view.url);
      if (status === 404 || status === 410) return { state: "absent", status };
      if (status >= 400) return { state: "failed", reason: `HTTP ${status}` };
      const first = await this.shoot(view.width);
      await this.load(view.url);
      let latest = await this.shoot(view.width);
      const moving: PageRect[] = [];
      let steady = true;
      if (!first.equals(latest)) {
        const third = await this.shoot(view.width);
        for (const [left, right] of [
          [first, latest],
          [latest, third],
        ] as const) {
          if (pngSize(left).height !== pngSize(right).height) steady = false;
          const regions = await comparePictures(this.blank, {
            before: { png: left, moving: [] },
            after: { png: right, moving: [] },
            scale: this.scale,
          });
          for (const { after, before } of regions) {
            const area = after ?? before;
            if (area === null) continue;
            moving.push({
              x: area.x - MOVING_MARGIN,
              y: area.y - MOVING_MARGIN,
              width: area.width + 2 * MOVING_MARGIN,
              height: area.height + 2 * MOVING_MARGIN,
            });
          }
        }
        latest = third;
      }
      const size = pngSize(latest);
      const width = size.width / this.scale;
      const height = size.height / this.scale;
      const share =
        moving.reduce((sum, rect) => sum + rect.width * rect.height, 0) / (width * height);
      if (share > MAX_MOVING_SHARE) steady = false;
      return {
        state: "taken",
        png: latest,
        width,
        height,
        title: (await this.page.title()).slice(0, 200),
        moving,
        steady,
      };
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      return {
        state: "failed",
        reason: message.includes("ERR_CONNECTION_REFUSED")
          ? "The page did not answer."
          : (message.split("\n")[0] ?? message).slice(0, 200),
      };
    }
  }
}
