// oxlint-disable effecttsgo/global-date -- This runs in the page, whose clock is what the scenario changes.
/// <reference lib="dom" />
import { expect } from "e2e";

import { test, WEB } from "./t3.ts";

const HOUR = 60 * 60_000;

for (const hours of [2, -2]) {
  test(
    `An opened result stays away when this device is ${hours} hours off`,
    WEB,
    async ({ t3, app, browser, screen }) => {
      await browser.addInitScript((offset) => {
        const RealDate = Date;
        const now = () => RealDate.now() + offset;
        globalThis.Date = new Proxy(RealDate, {
          construct: (target, args) =>
            Reflect.construct(target, args.length === 0 ? [now()] : args),
          get: (target, key) => (key === "now" ? now : Reflect.get(target, key)),
        });
      }, hours * HOUR);
      const project = await t3.project("demo");
      const finish = (title: string) => t3.thread({ project, title, messages: [title] });
      const comeBack = async () => {
        await browser.evaluate((key) => {
          const lastUsedAt = Date.now() - 40 * 60_000;
          localStorage.setItem(
            key,
            JSON.stringify({ state: { activity: { lastUsedAt, window: null } }, version: 0 }),
          );
          return null;
        }, "t3code:fox-activity:v1");
        await browser.reload();
      };
      const away = screen.getByRole("region", "While you were away");

      await finish("Old result");
      await t3.open("/");
      await comeBack();
      await expect(away.getByRole("button", /Old result/)).toBeVisible({ timeout: 90_000 });
      await app.screenshot("old-result-listed");
      await away.getByRole("button", /Old result/).tap();
      await screen.getByText("Old result", { exact: true }).first().waitFor();

      await finish("New result");
      await t3.open("/");
      await comeBack();
      await expect(away.getByRole("button", /New result/)).toBeVisible({ timeout: 90_000 });
      await expect(away.getByRole("button", /Old result/)).toHaveCount(0);
      await app.screenshot("only-new-result-listed");
    },
  );
}
