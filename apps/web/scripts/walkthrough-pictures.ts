// oxlint-disable effecttsgo/node-builtin-import -- a small script around a browser
// Takes the pictures on "See what else Fox can do" from a running Fox with a fresh home.
// node apps/web/scripts/walkthrough-pictures.ts <pairing address> [feature,feature]
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { chromium, type Page } from "playwright";

const SIZE = { width: 960, height: 600 };
const VIEW = { width: 1180, height: 820 };
const FOLDER = NodePath.join(import.meta.dirname, "../src/components/tour/pictures");

interface Picture {
  /** The step of the card on whose page it is taken. */
  readonly step?: number;
  /** The dark picture shows the same page again, with what was typed into it. */
  readonly staysOpen?: true;
  readonly prepare?: (page: Page) => Promise<unknown>;
  /** What stands in the picture. Without it, the whole window. */
  readonly of?: string;
  /** How much of the window the picture shows, in pixels. */
  readonly width?: number;
  /** Which part of it: its start at the top left, its end at the lower left, its top or its middle. */
  readonly from?: "start" | "end" | "top" | "middle";
}

const press =
  (name: string | RegExp, role: "button" | "menuitem" = "button") =>
  (page: Page) =>
    page.getByRole(role, { name }).first().click();
const mark = (name: string) => `[data-tour="${name}"]`;
const menu = '[data-slot="menu-popup"], [data-slot="popover-popup"]';
const openSplit = (name: string) => async (page: Page) => {
  await page.locator(mark("split")).first().click();
  await page.locator(menu).getByText(name, { exact: true }).first().click();
};

const openChanges = async (page: Page) => {
  if (await page.locator(mark("undo")).first().isHidden()) {
    await page.locator(mark("pane-changes")).first().click();
  }
};

const PICTURES: Readonly<Record<string, Picture>> = {
  beside: { prepare: openChanges },
  changes: { prepare: openChanges, of: mark("undo"), width: 480, from: "top" },
  race: {
    prepare: press("Choose agents"),
    of: '[data-slot="dialog-popup"]',
    width: 560,
    from: "top",
  },
  commander: {
    prepare: async (page) => {
      const plan = page.locator("[data-plan-id]").first();
      const turnOn = plan.getByRole("button", { name: "Turn on Workflows" });
      if (await turnOn.isVisible()) {
        await turnOn.click();
        await plan.getByRole("button", { name: "Try once" }).click();
      }
      await page.getByText("1 of 1 passed").waitFor({ timeout: 40_000 });
      if (!(await plan.getByText("Checks passed").isVisible())) {
        await plan.getByRole("button").first().click();
      }
    },
    of: "[data-plan-id]",
    width: 640,
    from: "start",
  },
  bots: { step: 1, of: `${mark("bot-sentence")}, ${mark("bot-routine")}`, width: 720, from: "top" },
  models: {
    prepare: (page) => page.locator('[data-chat-provider-model-picker="true"]').first().click(),
    of: '[data-slot="popover-popup"], [data-slot="menu-popup"]',
    width: 560,
  },
  permissions: {
    prepare: (page) => page.locator('[data-composer-shortcut="composer.mode"]').first().click(),
    of: menu,
  },
  steps: {
    prepare: async (page) => {
      await page.locator("[data-timeline-root]").first().hover();
      await press(/Go through the steps/u)(page);
    },
  },
  memory: { prepare: press("Write a note"), of: '[data-slot="dialog-popup"]', width: 560 },
  skills: { of: "#fox-skills", from: "start" },
  tasks: {
    prepare: (page) => page.locator(mark("new-task")).first().click(),
    of: '[data-slot="dialog-popup"]:not([data-app-modal])',
    width: 640,
    from: "top",
  },
  learning: { of: "#learning", from: "start" },
  decisions: { of: "#decision-engine", from: "start" },
  "local-models": { of: "#local-models", from: "start" },
  terminals: {
    staysOpen: true,
    prepare: async (page) => {
      await openSplit("Terminal")(page);
      await page.waitForTimeout(4_000);
      await page.locator(".xterm, [data-terminal-surface], canvas").last().click();
      await page.keyboard.type("PS1='$ '; clear; ls; git log --oneline\n");
      await page.waitForTimeout(1_500);
    },
  },
  computer: { of: "#computer-control", from: "start" },
  "super-agent": { of: "#super-agent-mode", from: "start" },
  browser: { staysOpen: true, prepare: openSplit("Preview") },
  phone: { of: "#phone-pairing", from: "end" },
  voice: { of: "#voice-transcription-destination", from: "start" },
  detail: {
    prepare: (page) => page.locator(mark("detail")).first().click(),
    of: menu,
    width: 560,
  },
  look: { of: "#theme", width: 560, from: "start" },
  "pull-requests": {},
  usage: {},
};

const [address, only] = process.argv.slice(2);
if (address === undefined) throw new Error("Give the pairing address of a Fox with a fresh home.");

NodeFS.mkdirSync(FOLDER, { recursive: true });
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: VIEW, deviceScaleFactor: 2 });
const page = await context.newPage();
await page.goto(address);
await page.waitForURL(({ pathname }) => pathname !== "/pair", { timeout: 60_000 });
await page.waitForTimeout(5_000);
const origin = new URL(address).origin;

await page.goto(`${origin}/walkthrough`);
await page.locator('[data-feature="changes"] button').first().click({ timeout: 20_000 });
await page.locator('section[aria-label="Walkthrough"]').waitFor({ timeout: 60_000 });
await page.waitForTimeout(3_000);
if (await page.getByText("First there must be an answer").isVisible()) {
  await page.locator('[data-chat-composer-stack="true"] [contenteditable="true"]').click();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(12_000);
}

for (const [id, picture] of Object.entries(PICTURES)) {
  if (only !== undefined && !only.split(",").includes(id)) continue;
  for (const mode of ["light", "dark"] as const) {
    try {
      await page.emulateMedia({ colorScheme: mode, reducedMotion: "reduce" });
      if (mode === "light" || !picture.staysOpen) {
        await page.goto(`${origin}/walkthrough`);
        await page.locator(`[data-feature="${id}"] button`).first().click({ timeout: 20_000 });
        const card = page.locator('section[aria-label="Walkthrough"]').first();
        await card.waitFor();
        for (let step = 0; step < (picture.step ?? 0); step++) {
          await card.getByRole("button", { name: "Next" }).click();
        }
        await page.waitForTimeout(2_000);
        await picture.prepare?.(page);
      }
      await page.addStyleTag({
        content: 'section[aria-label="Walkthrough"] { visibility: hidden !important }',
      });
      await page.evaluate(() => {
        for (const marked of document.querySelectorAll("[data-tour-target]")) {
          marked.removeAttribute("data-tour-target");
        }
      });
      await page.waitForTimeout(1_200);
      const clip = await page.evaluate(
        ({ of, width = 480, from = "middle", view }) => {
          if (of === undefined) return { x: 0, y: 0, width: view.width, height: view.width / 1.6 };
          const box = [...document.querySelectorAll(of)]
            .map((element) => element.getBoundingClientRect())
            .filter((found) => found.width > 0)
            .at(-1)!;
          const height = width / 1.6;
          const y =
            from === "end"
              ? box.bottom + 16 - height
              : from === "middle"
                ? box.top + box.height / 2 - height / 2
                : box.top - 16;
          const x =
            from === "start" || from === "end"
              ? box.left - 16
              : box.left + box.width / 2 - width / 2;
          const within = (value: number, most: number) => Math.max(0, Math.min(value, most));
          return {
            x: within(x, view.width - width),
            y: within(y, view.height - height),
            width,
            height,
          };
        },
        { ...picture, prepare: undefined, view: VIEW },
      );
      const png = await page.screenshot({ clip });
      const webp = await page.evaluate(
        async ({ source, size }) => {
          const image = new Image();
          image.src = `data:image/png;base64,${source}`;
          await image.decode();
          const canvas = Object.assign(document.createElement("canvas"), size);
          const context = canvas.getContext("2d")!;
          context.imageSmoothingQuality = "high";
          context.drawImage(image, 0, 0, size.width, size.height);
          return canvas.toDataURL("image/webp", 0.82).split(",")[1]!;
        },
        { source: png.toString("base64"), size: SIZE },
      );
      NodeFS.writeFileSync(
        NodePath.join(FOLDER, `${id}-${mode}.webp`),
        Buffer.from(webp, "base64"),
      );
      console.log(`${id} ${mode}`);
    } catch (cause) {
      console.log(`${id} ${mode}: ${String(cause).split("\n")[0]}`);
    }
  }
}
await browser.close();
