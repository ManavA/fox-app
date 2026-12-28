import { describe, expect, it } from "vite-plus/test";

import {
  balancePanes,
  decodePaneTree,
  movePane,
  neighborPane,
  swapPanes,
  layoutPanes,
  paneIds,
  paneRow,
  reconcilePanes,
  removePane,
  restorePane,
  setSplitRatio,
  splitPane,
  type PaneNode,
} from "./paneTree";

/** a | (b over (c | d)) */
const nested = splitPane(
  splitPane(splitPane("a", "a", "b", "horizontal"), "b", "c", "vertical"),
  "c",
  "d",
  "horizontal",
);

const places = (root: PaneNode) => Object.fromEntries(layoutPanes(root).panes);

describe("paneTree", () => {
  it("nests splits in both directions", () => {
    expect(places(nested)).toEqual({
      a: { x: 0, y: 0, width: 0.5, height: 1 },
      b: { x: 0.5, y: 0, width: 0.5, height: 0.5 },
      c: { x: 0.5, y: 0.5, width: 0.25, height: 0.5 },
      d: { x: 0.75, y: 0.5, width: 0.25, height: 0.5 },
    });
    expect(layoutPanes(nested).dividers.map(({ path, direction }) => [path, direction])).toEqual([
      ["", "horizontal"],
      ["1", "vertical"],
      ["11", "horizontal"],
    ]);
  });

  it("gives a closed pane's room to the other side of its split", () => {
    expect(places(removePane(nested, "b")!)).toMatchObject({
      a: { width: 0.5, height: 1 },
      c: { width: 0.25, height: 1 },
      d: { width: 0.25, height: 1 },
    });
    expect(removePane("a", "a")).toBeNull();
  });

  it("resizes one split and keeps both sides usable", () => {
    expect(places(setSplitRatio(nested, "11", 0.2))).toMatchObject({
      a: { width: 0.5 },
      c: { width: 0.1 },
      d: { width: 0.4 },
    });
    expect(places(setSplitRatio(nested, "", 5))).toMatchObject({ a: { width: 0.9 } });
  });

  it("restores a closed pane to its place, or at the end once the rest has changed", () => {
    const sized = setSplitRatio(nested, "1", 0.3);
    const withoutB = removePane(sized, "b")!;
    expect(restorePane(withoutB, sized, "b")).toEqual(sized);
    expect(restorePane(removePane(withoutB, "a")!, sized, "b")).toEqual(removePane(sized, "a"));
    expect(paneIds(restorePane(splitPane(withoutB, "a", "e", "vertical"), sized, "b"))).toEqual([
      "a",
      "e",
      "c",
      "d",
      "b",
    ]);
  });

  it("follows the panes that exist", () => {
    expect(paneIds(reconcilePanes(nested, ["d", "a", "new"]))).toEqual(["a", "d", "new"]);
    expect(paneIds(reconcilePanes("gone", ["x", "y"]))).toEqual(["x", "y"]);
  });

  it("shares a line evenly, however many panes it holds", () => {
    const five = ["a", "b", "c", "d", "e"];
    const row = places(paneRow(five, "vertical"));
    expect(five.map((id) => row[id]!.height)).toEqual(five.map(() => expect.closeTo(0.2)));
  });

  it("reads back what was stored and refuses damaged trees", () => {
    const split = { direction: "horizontal", ratio: 0.5, first: "a", second: "b" };
    expect(decodePaneTree(JSON.parse(JSON.stringify(nested)))).toEqual(nested);
    expect(decodePaneTree({ ...split, ratio: "wide" })).toEqual(split);
    expect(decodePaneTree({ ...split, second: "a" })).toBeNull();
    expect(decodePaneTree({ ...split, direction: "diagonal" })).toBeNull();
    expect(decodePaneTree(null)).toBeNull();
  });
});

it("moves across a shared edge, preferring the pane last left on that side", () => {
  const grid = splitPane(splitPane(nested, "a", "e", "vertical"), "b", "f", "horizontal");
  expect(neighborPane(nested, "a", "right")).toBe("b");
  expect(neighborPane(nested, "a", "right", "c")).toBe("c");
  expect(neighborPane(setSplitRatio(nested, "1", 0.2), "a", "right")).toBe("c");
  expect(neighborPane(nested, "c", "left")).toBe("a");
  expect(neighborPane(grid, "e", "up")).toBe("a");
  expect(neighborPane(grid, "f", "down")).toBe("d");
  expect(neighborPane(nested, "d", "right")).toBeNull();
});

it.each(["left", "right", "up", "down"] as const)("moves a pane to the %s edge", (direction) => {
  const moved = movePane(nested, "a", "d", direction);
  expect(paneIds(moved).sort()).toEqual(["a", "b", "c", "d"]);
  expect(neighborPane(moved, "d", direction)).toBe("a");
  expect(movePane("a", "a", "missing", direction)).toBe("a");
});

it("swaps across splits and balances nested lines by their pane counts", () => {
  expect(places(swapPanes(nested, "a", "c")).c).toEqual(places(nested).a);
  expect(paneIds(swapPanes(nested, "a", "missing"))).toEqual(paneIds(nested));
  const row = splitPane(nested, "d", "e", "horizontal");
  const balanced = places(balancePanes(row));
  expect([balanced.c!.width, balanced.d!.width, balanced.e!.width]).toEqual(
    Array.from({ length: 3 }, () => expect.closeTo(1 / 6)),
  );
});
