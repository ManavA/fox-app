import { describe, expect, it } from "vite-plus/test";

import { diffFenceFile, diffFenceLines, stepDiffLines } from "./diffFenceLines";

const marked = (code: string) =>
  diffFenceLines(code)?.map(({ kind, text, marks }) => [
    kind,
    ...marks.map(([start, end]) => text.slice(start, end)),
  ]);

describe("diffFenceLines", () => {
  it("marks the words that changed between paired lines", () => {
    expect(
      marked("@@ -1,2 +1,3 @@\n keep\n-return fetchSession(id);\n+return refresh(id);\n+more\n"),
    ).toEqual([
      ["meta"],
      ["context"],
      ["removed", "fetchSession"],
      ["added", "refresh"],
      ["added"],
    ]);
  });

  it("marks nothing when a line was rewritten", () => {
    expect(marked("-const a = 1;\n+throw new Error('gone')\n")).toEqual([["removed"], ["added"]]);
  });

  it("refuses text that changes no lines", () => {
    expect(diffFenceLines("just words\nand more")).toBeNull();
  });
});

it("names the changed file", () => {
  expect(diffFenceFile("--- a/x.ts\n+++ b/src/x.ts\n@@ -1 +1 @@\n-a\n+b")).toBe("src/x.ts");
  expect(diffFenceFile("-a\n+b")).toBeNull();
});

it("numbers a patch's lines and marks where it skips", () => {
  const patch =
    "--- a/x.ts\n+++ b/x.ts\n@@ -4,2 +4,3 @@\n keep\n-old\n+new\n+more\n@@ -20 +21 @@\n-a\n+b\n";
  expect(stepDiffLines(patch)?.map(({ number, text }) => [number, text])).toEqual([
    [4, " keep"],
    [5, "-old"],
    [5, "+new"],
    [6, "+more"],
    [null, "⋯"],
    [20, "-a"],
    [21, "+b"],
  ]);
});

it("keeps file names and hides environment values in a mixed patch", () => {
  const patch = [
    "--- a/src/settings.ts",
    "+++ b/src/settings.ts",
    "@@ -1 +1 @@",
    "-const enabled = false",
    "+const enabled = true",
    "--- a/.env.local",
    "+++ b/.env.local",
    "@@ -1 +1 @@",
    "-FEATURE_VALUE=old",
    "+FEATURE_VALUE=new",
  ].join("\n");
  expect(
    stepDiffLines(patch)
      ?.filter((line) => line.kind !== "meta")
      .map(({ fileName, text }) => [fileName, text]),
  ).toEqual([
    ["src/settings.ts", "-const enabled = false"],
    ["src/settings.ts", "+const enabled = true"],
    [".env.local", "-FEATURE_VALUE=…"],
    [".env.local", "+FEATURE_VALUE=…"],
  ]);
});
