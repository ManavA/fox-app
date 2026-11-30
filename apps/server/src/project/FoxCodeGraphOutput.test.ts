import { describe, expect, it } from "@effect/vitest";
import { parseFoxCodeGraph, parseFoxSymbolMatches } from "./FoxCodeGraphOutput.ts";

describe("Fox 0.2.6 graph output", () => {
  it("reads grouped callers and preserves name-guess confidence", () => {
    const result = parseFoxCodeGraph(
      "callers",
      `
4 lines name \`xyzTarget\`: 2 calls (2 guessed), 1 definition, 1 import
callers of ~c:d2 function xyzTarget  src/a.ts:1
2 call sites in 2 files, 2 guessed by name, likely
src/
 a.ts (2)
  :2,5 xyzCaller c:d3 guess by name
   :2 | export function xyzCaller() { return xyzTarget() }
 b.ts (1)
  :2 xyzOther c:d5 guess by name | export function xyzOther() { return xyzTarget() }
import lines:
  src/b.ts:1 | import { xyzTarget } from "./a";
~ tree-sitter, name-resolved
`,
    );
    expect(result).toMatchObject({
      status: "ok",
      stale: false,
      edges: [
        { name: "xyzCaller", path: "src/a.ts", line: 2, confidence: "likely" },
        { name: "xyzCaller", path: "src/a.ts", line: 5, confidence: "likely" },
        { name: "xyzOther", path: "src/b.ts", line: 2, confidence: "likely" },
      ],
    });
  });

  it("reads impact rows across depths and ignores auxiliary locations", () => {
    const result = parseFoxCodeGraph(
      "impact",
      `
impact of ~c:d2 function xyzTarget  src/a.ts:1: 3 symbols; per depth 2/1
d1
 src/a.ts
  :2 xyzCaller c:d3 | export function xyzCaller() { return xyzTarget() }
 src/b.ts
  :2 xyzOther c:d5 guess by name
d2
 src/a.ts
  :3 xyzOuter c:d4 guess (via a guessed caller)
partial at d2: stopped after 100 dependents
import lines:
  src/b.ts:1 | import { xyzTarget } from "./a";
~ tree-sitter, name-resolved
`,
    );
    expect(result?.edges).toEqual([
      { name: "xyzCaller", path: "src/a.ts", line: 2, confidence: "certain" },
      { name: "xyzOther", path: "src/b.ts", line: 2, confidence: "likely" },
      { name: "xyzOuter", path: "src/a.ts", line: 3, confidence: "likely" },
    ]);
    expect(result?.truncated).toBe(true);
  });

  it("recognizes ambiguity, stale rows and missing definitions", () => {
    expect(
      parseFoxCodeGraph(
        "callers",
        'no symbol matches "missing" (try fox_find q=missing kind=symbol)',
      )?.status,
    ).toBe("not-found");
    expect(
      parseFoxCodeGraph(
        "callers",
        `
2 matches; others: c:d6 xyzTarget
callers of ~c:d2 function xyzTarget  src/a.ts:1
0 call sites in 0 files
`,
      )?.status,
    ).toBe("ambiguous");
    expect(
      parseFoxCodeGraph(
        "callers",
        `
callers of s:d2 method run()  Sources/A.swift:5  ~stale
1 call sites in 1 files
Sources/B.swift (1)
  :8 ~Thing.call s:d3
~ = stale (file changed since its unit was built) or merged tree-sitter result
`,
      ),
    ).toMatchObject({
      stale: true,
      edges: [{ name: "Thing.call", path: "Sources/B.swift", line: 8, confidence: "likely" }],
    });
    expect(parseFoxCodeGraph("impact", "unknown format")).toBeUndefined();
  });

  it("reads local definition locations and rejects global results", () => {
    expect(
      parseFoxSymbolMatches(`
~c:d2 function xyzTarget  src/a.ts:1  refs:4
~c:d6 function xyzTargetElse  path with spaces.ts:3  refs:0
~c:d7 function globalResult  src/a.ts:1  refs:1 (other-project)
`),
    ).toEqual([
      { name: "xyzTarget", path: "src/a.ts", line: 1 },
      { name: "xyzTargetElse", path: "path with spaces.ts", line: 3 },
    ]);
  });
});
