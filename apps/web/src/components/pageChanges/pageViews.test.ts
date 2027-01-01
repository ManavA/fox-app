import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { PageViewChange } from "@t3tools/contracts/pageChanges";
import { expect, it } from "vite-plus/test";

import { samplePageChanges } from "../../../test/pageChanges";
import { changedViewFrom, pagesOf } from "./pageViews";

const sample = samplePageChanges(ThreadId.make("thread"), RunId.make("run")).views[0]!;
const view = (
  path: string,
  width: number,
  scheme: PageViewChange["scheme"],
  state: PageViewChange["state"],
  title = "",
): PageViewChange => ({
  ...sample,
  id: `${path}-${width}-${scheme}`,
  path,
  width,
  scheme,
  state,
  title,
});

it("gathers the views of a page and counts only real changes", () => {
  const pages = pagesOf([
    view("/prices", 390, "light", "changed", "Prices"),
    view("/", 390, "light", "same", "Shop"),
    view("/prices", 390, "dark", "unsteady", "Prices"),
    view("/prices", 1280, "light", "added", "Prices"),
  ]);
  expect(pages.map(({ title, changes }) => [title, changes])).toEqual([
    ["Prices", 2],
    ["Shop", 0],
  ]);
  expect(pages[0]!.views.map(({ width, scheme }) => `${width} ${scheme}`)).toEqual([
    "390 light",
    "1280 light",
    "390 dark",
  ]);
});

it("drops a title that two pages share, because it names neither", () => {
  const pages = pagesOf([
    view("/", 390, "light", "changed", "Shop"),
    view("/cart", 390, "light", "changed", "Shop"),
  ]);
  expect(pages.map(({ title }) => title)).toEqual([null, null]);
});

it("steps over views without a change in both directions", () => {
  const views = [
    view("/", 390, "light", "changed"),
    view("/", 1280, "light", "same"),
    view("/", 390, "dark", "notCompared"),
    view("/", 1280, "dark", "changed"),
  ];
  expect(changedViewFrom(views, views[0]!, 1)).toBe(views[3]);
  expect(changedViewFrom(views, views[1]!, -1)).toBe(views[0]);
  expect(changedViewFrom(views, views[1]!, 1)).toBe(views[3]);
  expect(changedViewFrom(views, views[3]!, 1)).toBeUndefined();
});
