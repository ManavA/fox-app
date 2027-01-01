import { expect, it } from "vite-plus/test";

import type { PageViewChange } from "@t3tools/contracts/pageChanges";
import { cropAround, pageComment } from "./pageComment";

const view: PageViewChange = {
  id: "home",
  path: "/",
  url: "http://localhost:4000/",
  title: "",
  width: 390,
  scheme: "dark",
  state: "changed",
  before: null,
  after: null,
  areas: [],
  moving: [],
  reason: null,
};
const rect = { x: 10, y: 500, width: 100, height: 40 };

it("keeps the cut inside the page", () => {
  expect(cropAround(rect, { width: 390, height: 550 })).toEqual({
    x: 0,
    y: 476,
    width: 134,
    height: 74,
  });
});

it("sends the element, and the area only when no element is known", () => {
  const element = { selector: "main > p", tagName: "p", html: "<p>Hi</p>", text: "Hi" };
  const base = {
    id: "c",
    createdAt: "2026-01-01T00:00:00Z",
    view,
    comment: " Too dark ",
    screenshot: null,
  };
  const known = pageComment({ ...base, area: { before: rect, after: rect, element } });
  expect(known.elements[0]).toMatchObject({ rect, element: { selector: "main > p" } });
  expect(known.regions).toEqual([]);
  expect(known.comment).toBe("Too dark\n(390 px wide, dark)");
  const gone = pageComment({ ...base, area: { before: rect, after: null, element: null } });
  expect(gone.regions[0]?.rect).toEqual(rect);
  expect(gone.comment).toContain("picture from before");
});
