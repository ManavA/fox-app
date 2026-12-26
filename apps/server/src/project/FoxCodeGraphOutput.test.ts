import { CodeGraphResult } from "@t3tools/contracts/project";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "@effect/vitest";
import { FoxGraphPage, parseFoxSymbolMatches, readFoxGraphPage } from "./FoxCodeGraphOutput.ts";

const decodeGraphResult = Schema.decodeUnknownSync(CodeGraphResult);
const decodePage = Schema.decodeUnknownOption(FoxGraphPage);
const readPage = (page: object) =>
  Option.getOrUndefined(Option.map(decodePage(page), readFoxGraphPage));

describe("fox find output", () => {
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
    nextCursor: 2,
  };

  it("decodes coverage, freshness, evidence and the CLI cursor", () => {
    expect(decodeGraphResult(readPage(packet))).toEqual({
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
    const result = readPage({
      ...packet,
      matches: [unanchored],
      edges: [...packet.edges, { ...packet.edges[0], ...unanchored }],
    });
    expect(decodeGraphResult(result)).toMatchObject({
      status: "ok",
      edges: [{ name: "first" }, { name: "second" }],
    });
    expect(result?.target).toBeUndefined();
  });

  it("decodes ambiguous and missing matches and rejects invalid versions and locations", () => {
    const matches = [target, { ...target, path: "other.py" }];
    const result = (fields: object) => readPage({ ...packet, ...fields });
    expect(
      decodeGraphResult(result({ matches, ambiguous: true, edges: [], nextCursor: null })),
    ).toMatchObject({ status: "ambiguous", matches, edges: [] });
    expect(decodeGraphResult(result({ matches: [], edges: [], nextCursor: null }))).toMatchObject({
      status: "not-found",
      matches: [],
      edges: [],
    });
    expect(result({ version: 2 })).toBeUndefined();
    expect(result({ edges: [{ ...packet.edges[0], line: "0" }] })).toBeUndefined();
  });
});
