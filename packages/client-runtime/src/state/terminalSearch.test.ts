import { expect, it } from "vite-plus/test";
import { searchPaletteTerminals } from "./terminalSearch.ts";

const candidates = [
  {
    title: "Vite",
    project: "Frontend",
    folder: "/work/ui",
    program: "",
    state: "working",
    updatedAt: 2,
    current: false,
  },
  {
    title: "Vite",
    project: "Docs",
    folder: "/work/site",
    program: "",
    state: "blocked",
    updatedAt: 1,
    current: false,
  },
  {
    title: "Vite",
    project: "Current",
    folder: "/work/current",
    program: "",
    state: "blocked",
    updatedAt: 3,
    current: true,
  },
  {
    title: "Review",
    project: "Backend",
    folder: "/work/api",
    program: "Codex",
    state: "idle",
    updatedAt: 4,
    current: false,
  },
] as const;

it("ranks equal terminal names by attention and puts the current terminal last", () => {
  expect(searchPaletteTerminals(candidates, "vite").map(({ project }) => project)).toEqual([
    "Docs",
    "Frontend",
    "Current",
  ]);
});

it("puts the terminal with exactly the searched name first, also when it is the current one", () => {
  const shell = { ...candidates[0], folder: "/work/v2" };
  const terminals = [
    { ...shell, title: "Terminal 1" },
    { ...shell, title: "Terminal 2", current: true },
  ];
  expect(searchPaletteTerminals(terminals, "terminal 2").map(({ title }) => title)).toEqual([
    "Terminal 2",
    "Terminal 1",
  ]);
});

it("only returns terminals for a search and matches project, folder, and program", () => {
  expect(searchPaletteTerminals(candidates, "  ")).toEqual([]);
  for (const query of ["backend", "api", "codex"]) {
    expect(searchPaletteTerminals(candidates, query)).toEqual([candidates[3]]);
  }
});

it("orders matching terminals by state and recency across a long list", () => {
  const many = Array.from({ length: 200 }, (_, index) => ({
    title: "Development shell",
    project: `Project ${index}`,
    folder: `/workspace/${index}`,
    program: "vite",
    state: index === 0 ? ("blocked" as const) : ("working" as const),
    updatedAt: index,
    current: index === 10,
  }));
  const results = searchPaletteTerminals(many, "vite");
  expect(results).toHaveLength(200);
  expect(results.slice(0, 3)).toEqual([many[0], many[199], many[198]]);
  expect(results.at(-1)).toBe(many[10]);
});
