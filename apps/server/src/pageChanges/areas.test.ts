import { expect, it } from "vite-plus/test";

import { joinAreas } from "./areas.ts";

const area = (x: number, y: number, width: number, height: number, selector: string | null) => ({
  before: { x, y, width, height },
  after: { x, y, width, height },
  element: selector === null ? null : { selector, tagName: "div", html: "", text: "" },
});

it("marks one changed thing once", () => {
  const corners = [area(24, 224, 24, 56, "main > button"), area(112, 224, 32, 56, "main > button")];
  expect(joinAreas(corners).map(({ after }) => after)).toEqual([
    { x: 24, y: 224, width: 120, height: 56 },
  ]);
  const overlapping = [
    area(24, 192, 256, 88, "main"),
    area(300, 10, 20, 20, null),
    area(112, 224, 32, 56, "main > button"),
  ];
  expect(joinAreas(overlapping).map(({ element }) => element?.selector)).toEqual([
    undefined,
    "main",
  ]);
});

it("keeps distant changes in one container, and added or removed parts, apart", () => {
  const apart = [area(0, 0, 20, 20, "main"), area(0, 900, 20, 20, "main")];
  expect(joinAreas(apart)).toEqual(apart);
  const added = { ...area(0, 10, 20, 20, "main"), before: null };
  expect(joinAreas([area(0, 0, 20, 20, "main"), added])).toHaveLength(2);
});
