import { CodeGraphResult } from "@t3tools/contracts/project";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "@effect/vitest";
import {
  parseFoxCodeGraph,
  parseFoxJsonCodeGraph,
  parseFoxSymbolMatches,
} from "./FoxCodeGraphOutput.ts";

const decodeGraphResult = Schema.decodeUnknownSync(CodeGraphResult);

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
        {
          name: "xyzOther",
          path: "src/b.ts",
          line: 2,
          confidence: "likely",
          evidence: "tree-sitter-guess",
        },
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
      {
        name: "xyzCaller",
        path: "src/a.ts",
        line: 2,
        confidence: "certain",
      },
      {
        name: "xyzOther",
        path: "src/b.ts",
        line: 2,
        confidence: "likely",
        evidence: "tree-sitter-guess",
      },
      {
        name: "xyzOuter",
        path: "src/a.ts",
        line: 3,
        confidence: "likely",
        evidence: "tree-sitter-guess",
      },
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

  it.each([
    ["all accounted for in indexed JS/TS code", "", "certain", false, false],
    ["may be incomplete: 1 unresolved line may use it", " guess by name", "likely", true, false],
    [
      "the index is stale for 1 file (a.ts): counts may be off",
      " guess by name",
      "likely",
      false,
      true,
    ],
  ] as const)(
    "decodes caller evidence when %s",
    (coverage, annotation, confidence, incomplete, stale) => {
      const result = decodeGraphResult(
        parseFoxCodeGraph(
          "callers",
          `
2 lines name \`target\`: 1 call, 1 definition; ${coverage}
callers of ~c:5 function target  a.ts:1
1 call sites in 1 files
a.ts (1)
  :2 caller c:6${annotation} | target()
~ tree-sitter, name-resolved
`,
        ),
      );
      expect(result).toMatchObject({
        status: "ok",
        target: { name: "target", path: "a.ts", line: 1 },
        edges: [{ name: "caller", path: "a.ts", line: 2, confidence }],
        stale,
      });
      expect(result.incomplete).toBe(incomplete || undefined);
      expect(result.edges[0]?.evidence).toBe(annotation ? "tree-sitter-guess" : undefined);
    },
  );

  it("decodes ambiguity alongside stale and incomplete coverage", () => {
    const result = decodeGraphResult(
      parseFoxCodeGraph(
        "impact",
        `
2 lines name \`target\`: 2 definitions; partial at d1: unresolved lines
2 matches; others: c:6 target
impact of ~c:5 function target  a.ts:1: 0 symbols; per depth 0/0
~ = stale (file changed since its unit was built)
`,
      ),
    );
    expect(result).toMatchObject({
      status: "ambiguous",
      matches: [{ name: "target", path: "a.ts", line: 1 }],
      edges: [],
      stale: true,
      incomplete: true,
    });
    expect(result.target).toBeUndefined();
  });

  it("decodes standalone coverage warnings and guessed top-level calls", () => {
    const result = decodeGraphResult(
      parseFoxCodeGraph(
        "callers",
        `
callers of ~c:5 function target  a.ts:1
1 call sites in 1 files, 1 guessed by name
may be incomplete: calls in 1 other file guessed another target
b.ts (1)
  :3 (top) guess by name | target()
~ tree-sitter, name-resolved
`,
      ),
    );
    expect(result).toMatchObject({
      incomplete: true,
      edges: [
        {
          name: "(top)",
          path: "b.ts",
          line: 3,
          confidence: "likely",
          evidence: "tree-sitter-guess",
        },
      ],
    });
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

describe("versioned Fox CLI graph output", () => {
  const target = { name: "target", path: "lib.py", line: 1 };
  const packet = {
    version: 1,
    target: "target",
    rel: "callers",
    matches: [target],
    ambiguous: false,
    edges: [
      { name: "first", path: "lib.py", line: 5, certainty: "certain", resolver: "tree-sitter" },
      { name: "second", path: "lib.py", line: 8, certainty: "guessed", resolver: "tree-sitter" },
    ],
    coverage: { complete: false, notes: [] },
    stale: true,
    next_cursor: 2,
  };

  it("decodes coverage, freshness, evidence and the CLI cursor", () => {
    expect(decodeGraphResult(parseFoxJsonCodeGraph("callers", JSON.stringify(packet)))).toEqual({
      version: 1,
      status: "ok",
      target,
      matches: [],
      edges: [
        { name: "first", path: "lib.py", line: 5, confidence: "certain" },
        {
          name: "second",
          path: "lib.py",
          line: 8,
          confidence: "likely",
          evidence: "tree-sitter-guess",
        },
      ],
      stale: true,
      incomplete: true,
      nextCursor: 2,
    });
  });

  it("retains navigable edges when a CLI location has no source anchor", () => {
    const unanchored = { ...target, path: null, line: 0 };
    const result = parseFoxJsonCodeGraph(
      "callers",
      JSON.stringify({
        ...packet,
        matches: [unanchored],
        edges: [...packet.edges, { ...packet.edges[0], ...unanchored }],
      }),
    );
    expect(decodeGraphResult(result)).toMatchObject({
      status: "ok",
      edges: [{ name: "first" }, { name: "second" }],
    });
    expect(result?.target).toBeUndefined();
  });

  it("decodes ambiguous and missing matches and rejects invalid versions and locations", () => {
    const matches = [target, { ...target, path: "other.py" }];
    const result = (fields: object) =>
      parseFoxJsonCodeGraph("callers", JSON.stringify({ ...packet, ...fields }));
    expect(
      decodeGraphResult(result({ matches, ambiguous: true, edges: [], next_cursor: null })),
    ).toMatchObject({ status: "ambiguous", matches, edges: [] });
    expect(decodeGraphResult(result({ matches: [], edges: [], next_cursor: null }))).toMatchObject({
      status: "not-found",
      matches: [],
      edges: [],
    });
    expect(result({ version: 2 })).toBeUndefined();
    expect(result({ rel: "impact" })).toBeUndefined();
    expect(result({ edges: [{ ...packet.edges[0], line: "0" }] })).toBeUndefined();
  });
});
