import { describe, expect, it } from "vite-plus/test";

import { foxCheckoutSlots, foxMapLayout, foxMapModuleCount, foxModuleCalls } from "./foxMap.ts";

const module = (id: string, symbols: number) => ({ id, files: 1, symbols, rank: 0.1 });
const layout = (
  modules: ReadonlyArray<ReturnType<typeof module>>,
  width: number,
  height: number,
  kept: ReadonlyArray<string> = [],
) =>
  foxMapLayout({
    modules,
    changed: new Map(kept.map((id) => [id, 1])),
    keep: new Set(kept),
    width,
    height,
  });

describe("foxMapLayout", () => {
  it("fills the box in rank order without overlap, larger for more symbols", () => {
    const { tiles, hidden } = layout(
      [module("a", 100), module("b", 400), module("c", 25)],
      600,
      300,
    );
    expect(hidden).toBe(0);
    expect(tiles.map((tile) => tile.module.id)).toEqual(["a", "b", "c"]);
    const areas = tiles.map(({ width, height }) => width * height);
    expect(areas.reduce((sum, area) => sum + area, 0)).toBeCloseTo(600 * 300);
    expect(areas[1]! / areas[0]!).toBeCloseTo(2);
    for (const [index, left] of tiles.entries()) {
      expect(left.x + left.width).toBeLessThanOrEqual(600.001);
      expect(left.y + left.height).toBeLessThanOrEqual(300.001);
      for (const right of tiles.slice(index + 1)) {
        const across =
          Math.min(left.x + left.width, right.x + right.width) - Math.max(left.x, right.x);
        const down =
          Math.min(left.y + left.height, right.y + right.height) - Math.max(left.y, right.y);
        expect(Math.min(across, down)).toBeLessThan(0.001);
      }
    }
  });

  it("leaves out what would be unreadable, but keeps a changed module", () => {
    const modules = Array.from({ length: 60 }, (_, index) => module(`m${index}`, 60 - index));
    const { tiles, hidden } = layout(modules, 336, 384, ["m59"]);
    expect(hidden).toBe(60 - tiles.length);
    expect(tiles.length).toBeGreaterThan(5);
    expect(tiles.at(-1)!.module.id).toBe("m59");
    expect(Math.min(...tiles.map(({ width }) => width))).toBeGreaterThanOrEqual(84);
    expect(Math.min(...tiles.map(({ height }) => height))).toBeGreaterThanOrEqual(44);
  });

  it("shows one module as one tile and none as nothing", () => {
    expect(layout([module("src", 4)], 300, 112).tiles).toMatchObject([
      { x: 0, y: 0, width: 300, height: 112 },
    ]);
    expect(layout([], 300, 112)).toEqual({ tiles: [], hidden: 0 });
  });
});

it("reads the number of modules fox left out from its note", () => {
  const map = {
    version: 1,
    project: "shop",
    focus: null,
    modules: [module("a", 1)],
    edges: [
      { from: "a", to: "b", calls: 3, certain: 1 },
      { from: "a", to: "c", calls: 2, certain: 2 },
      { from: "b", to: "a", calls: 2, certain: 2 },
    ],
    symbols: [],
    checkouts: [],
    coverage: {
      complete: false,
      notes: [
        "400 of 803 module edges are listed, the most certain calls first.",
        "60 of 200 modules are listed, the highest ranks first.",
      ],
    },
    stale: false,
  } as const;
  expect(foxMapModuleCount(map)).toBe(200);
  expect(foxMapModuleCount({ ...map, coverage: { complete: true, notes: [] } })).toBe(1);
  expect(foxModuleCalls(map, "a")).toEqual({
    calls: [
      { id: "c", calls: 2, guessed: 0 },
      { id: "b", calls: 3, guessed: 2 },
    ],
    calledBy: [{ id: "b", calls: 2, guessed: 0 }],
  });
});

it("gives checkouts distinct colours that do not depend on their order", () => {
  const names = ["main", "gift-cards", "change-tax", "a", "b", "c", "d", "e"];
  const slots = foxCheckoutSlots(names, 8);
  expect(new Set(slots.values()).size).toBe(8);
  expect(foxCheckoutSlots(names.toReversed(), 8)).toEqual(slots);
  expect(foxCheckoutSlots([...names, "f"], 8).get("f")).toBeLessThan(8);
});
